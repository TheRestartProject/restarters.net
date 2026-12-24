// The only module that sends waiting item changes and photos to the server.
// Each request is sent at most one at a time, in the order the changes were
// made, and an item's own changes stay in order behind each other while other
// items carry on. Nothing leaves the waiting list until the server has
// answered for it, so a lost reply only ever means "send the same thing again"
// (creates and photo attachments carry a client-made id the server recognises).

import { WrongShapeError, classify, hasNoAnswer } from './errors.js'
import { laneKeyOf } from './deviceRows.js'

const LOCK_NAME = 'restarters-sync'
const TIMER_MS = 30000
const RATE_LIMIT_MS = 60000
const BACKOFF_FIRST_MS = 5000
const BACKOFF_MAX_MS = 300000
const REFUSALS_BEFORE_FAILED = 5
const RECENT_RESULTS = 200
const PROBES_BEFORE_DOUBT = 3
const SUSPECT_EVERY_MS = 300000

const isObject = (v) => v !== null && typeof v === 'object'

function expectShape(reply, ok) {
  if (!ok(reply)) {
    throw new WrongShapeError()
  }

  return reply
}

const objectReply = (reply) => expectShape(reply, isObject)
const deviceReply = (reply) =>
  expectShape(reply, (r) => isObject(r) && typeof r.id === 'number' && isObject(r.device))
// The site answers an edit with the id as it appeared in the address, a
// string, so only the item itself has to look right.
const updateReply = (reply) => expectShape(reply, (r) => isObject(r) && isObject(r.device))
const listReply = (reply) =>
  expectShape(reply, (r) => isObject(r) && Array.isArray(r.data) && r.data.every(isObject))

// Marks an error as coming from a request, as opposed to the waiting list or
// the photo store: only the first kind is judged by the outcome table.
class ApiFail {
  constructor(error) {
    this.error = error
  }
}

async function viaApi(call, check = (r) => r) {
  try {
    return check(await call())
  } catch (error) {
    throw new ApiFail(error)
  }
}

export function createSyncEngine({
  outbox,
  photos,
  api,
  connectivity,
  canSend = () => false,
  // Waiting items that cannot go only because the person is not yet confirmed
  // keep the timer running, and each pass first asks for the confirmation.
  awaitingSession = () => false,
  confirmSession = async () => {},
  onChange = () => {},
  onProblem = () => {},
  setTimeout: setTimer = (...a) => globalThis.setTimeout(...a),
  clearTimeout: clearTimer = (...a) => globalThis.clearTimeout(...a),
  monotonicNow = () => globalThis.performance.now(),
  isVisible = () => true,
  locks = null,
}) {
  let running = null
  let again = false
  let paused = false
  let stopped = false
  let started = false
  let pausedUntil = 0
  let timer = null

  // Counts every successful request, so "something else worked since the
  // first refusal" can be told apart from "the whole site is down".
  let successes = 0
  const firstRefusalAt = new Map()
  const backoff = new Map()
  const problems = { needsSignIn: false, needsConsent: false, storage: false }
  const needsRefresh = new Set()
  // Ops that got no answer last time: tried after everything else that can be
  // sent, so one stuck request cannot keep the others from going.
  const noAnswer = new Set()

  let readSeq = 0
  const waiters = new Set()
  const recent = new Map()

  // ---- reporting ----------------------------------------------------------

  function safely(fn, arg) {
    try {
      fn(arg)
    } catch {
      // A broken listener must not stop the sending.
    }
  }

  function setProblem(key, value) {
    if (problems[key] !== value) {
      problems[key] = value
      safely(onProblem, { [key]: value })
    }
  }

  function noteSuccess() {
    successes += 1
  }

  // ---- waiters ------------------------------------------------------------

  function remember(opId, value) {
    recent.set(opId, value)
    if (recent.size > RECENT_RESULTS) {
      recent.delete(recent.keys().next().value)
    }
  }

  function settle(opId, value) {
    remember(opId, value)
    for (const w of [...waiters]) {
      if (w.opId === opId) {
        w.finish(value)
      }
    }
  }

  function settlePending({ all }) {
    for (const w of [...waiters]) {
      if (all || w.at < readSeq) {
        w.finish({ status: 'pending' })
      }
    }
  }

  function waitFor(opId, ms) {
    return new Promise((resolve) => {
      if (recent.has(opId)) {
        resolve(recent.get(opId))

        return
      }
      const w = {
        opId,
        at: readSeq,
        timer: null,
        finish(value) {
          waiters.delete(w)
          if (w.timer !== null) {
            clearTimer(w.timer)
          }
          resolve(value)
        },
      }
      waiters.add(w)
      w.timer = setTimer(() => {
        w.timer = null
        w.finish({ status: 'pending' })
      }, ms)
    })
  }

  // ---- one pass over the waiting list ---------------------------------------

  const backoffDelay = (count) => Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (count - 1))

  async function pass() {
    const attempted = new Set()
    const idCache = new Map()
    const touched = new Set()
    const result = { completed: 0, changed: false, hardStop: false }

    async function laneOf(op) {
      if (op.deviceId !== null && op.deviceId !== undefined) {
        return laneKeyOf(op)
      }
      if (!idCache.has(op.localId)) {
        const id = await outbox.resolveServerId(op)
        if (id !== null && id !== undefined) {
          idCache.set(op.localId, id)
        }
      }

      return laneKeyOf(op, { [op.localId]: idCache.get(op.localId) })
    }

    async function serverIdOf(op) {
      if (op.deviceId !== null && op.deviceId !== undefined) {
        return op.deviceId
      }
      await laneOf(op)

      return idCache.get(op.localId) ?? null
    }

    async function nextOp() {
      const ops = await outbox.ops({ mine: true })
      readSeq += 1
      for (const includeStuck of [false, true]) {
        const blocked = new Set()
        for (const op of ops) {
          const lane = await laneOf(op)
          if (blocked.has(lane)) {
            continue
          }
          // Given up on until the person decides. Later changes need the item
          // to exist, so only a refused create holds them back.
          if (op.state === 'failed') {
            if (op.kind === 'device.create') {
              blocked.add(lane)
            }
            continue
          }
          const waitingOut = (backoff.get(lane)?.until ?? 0) > monotonicNow()
          if (
            attempted.has(op.id) ||
            waitingOut ||
            !canSend(op) ||
            (!includeStuck && noAnswer.has(op.id))
          ) {
            blocked.add(lane)
            continue
          }

          return { op, ops }
        }
      }

      return null
    }

    function finished(op, lane, reply) {
      noteSuccess()
      result.completed += 1
      result.changed = true
      touched.add(op.eventId)
      backoff.delete(lane)
      noAnswer.delete(op.id)
      firstRefusalAt.delete(op.id)
      connectivity?.reportResponse?.()
      for (const key of ['needsSignIn', 'needsConsent']) {
        setProblem(key, false)
      }
      settle(op.id, { status: 'done', result: reply })
    }

    function refused(op, error, code) {
      result.changed = true
      attempted.add(op.id)
      settle(op.id, { status: 'refused', error, code })
    }

    async function failure(op, lane, error) {
      const outcome = classify(op.kind, error)
      if (isObject(error) && error.status) {
        connectivity?.reportResponse?.()
      }

      switch (outcome.action) {
        case 'success': {
          const serverId = op.kind === 'device.delete' ? (await serverIdOf(op)) : null
          await complete(op, lane, { id: serverId }, serverId)

          return 'next'
        }
        case 'refused': {
          const marked = await outbox.markRefused(op, outcome.code, error.status)
          refused(op, error, outcome.code)
          if (!marked) {
            attempted.add(op.id)
          }

          return 'next'
        }
        case 'needs-sign-in':
        case 'needs-consent':
          await outbox.markQueued(op)
          setProblem(outcome.action === 'needs-sign-in' ? 'needsSignIn' : 'needsConsent', true)
          result.hardStop = true
          result.changed = true

          return 'stop'
        case 'rate-limited':
          await outbox.markQueued(op)
          pausedUntil = monotonicNow() + RATE_LIMIT_MS
          result.hardStop = true
          result.changed = true

          return 'stop'
        case 'retry-later':
        case 'server-refusal': {
          const updated = await outbox.markQueued(op, { code: null, status: error.status })
          result.changed = true
          attempted.add(op.id)
          const entry = backoff.get(lane) || { count: 0, until: 0 }
          entry.count += 1
          entry.until = monotonicNow() + backoffDelay(entry.count)
          backoff.set(lane, entry)
          if (outcome.action === 'server-refusal' && updated) {
            if (updated.refusals <= 1 || !firstRefusalAt.has(op.id)) {
              firstRefusalAt.set(op.id, successes)
            }
            if (updated.refusals >= REFUSALS_BEFORE_FAILED && successes > firstRefusalAt.get(op.id)) {
              await outbox.markFailed(updated, 'server_error', error.status)
              settle(op.id, { status: 'refused', error, code: 'server_error' })
            }
          }

          return 'next'
        }
        default: {
          // No answer, or an answer that is not the server's.
          await outbox.markQueued(op)
          noAnswer.add(op.id)
          if (hasNoAnswer(error)) {
            connectivity?.reportNoResponse?.()
          }
          result.hardStop = true
          result.changed = true

          return 'stop'
        }
      }
    }

    async function complete(op, lane, reply, serverId) {
      switch (op.kind) {
        case 'device.create':
          await outbox.completeCreate(op, reply.device)
          break
        case 'device.update':
          await outbox.completeUpdate(op, reply.device)
          break
        case 'device.delete':
          await outbox.completeDelete(op, serverId ?? null)
          break
        case 'photo.add':
          await outbox.completePhotoAdd(op)
          break
        default:
          await outbox.completePhotoRemove(op)
      }
      finished(op, lane, reply)
    }

    // Returns 'next' or 'stop'.
    async function send(op0, lane) {
      let serverId = null
      if (op0.kind !== 'device.create') {
        serverId = await serverIdOf(op0)
        if (serverId === null && op0.kind !== 'device.delete') {
          const createWaits = (await outbox.ops({ mine: true })).some(
            (o) => o.kind === 'device.create' && o.localId === op0.localId && o.localId !== null,
          )
          if (createWaits) {
            attempted.add(op0.id)
          } else {
            await outbox.markRefused(op0, 'item_gone', null)
            refused(op0, null, 'item_gone')
          }

          return 'next'
        }
      }

      const op = await outbox.markSending(op0)
      if (!op) {
        return 'next'
      }
      // Sent again (a person corrected an item marked not sent): the old
      // refusal is no longer current, so the corrected save is judged on its
      // own answer.
      recent.delete(op.id)
      result.changed = true

      // The person can change between choosing the op and sending it.
      if (!canSend(op)) {
        await outbox.markQueued(op)

        return 'stop'
      }

      try {
        switch (op.kind) {
          case 'device.create': {
            const reply = await viaApi(
              () => api.createDevice({ ...op.payload, eventid: op.eventId, client_uuid: op.clientUuid }),
              deviceReply,
            )
            await complete(op, lane, reply)
            break
          }
          case 'device.update': {
            const reply = await viaApi(
              () => api.updateDevice(serverId, { ...op.payload, eventid: op.eventId }),
              updateReply,
            )
            await complete(op, lane, reply)
            break
          }
          case 'device.delete': {
            let id = serverId
            if (id === null) {
              const list = await viaApi(() => api.listDevices(op.eventId), listReply)
              noteSuccess()
              const found = op.clientUuid ? list.data.find((d) => d.client_uuid === op.clientUuid) : null
              if (!found) {
                await complete(op, lane, { id: null }, null)
                break
              }
              id = found.id
            }
            const reply = await viaApi(() => api.deleteDevice(id), objectReply)
            await complete(op, lane, reply, id)
            break
          }
          case 'photo.remove': {
            let idxref = op.idxref
            if (idxref === null || idxref === undefined) {
              // Removed while its attachment might already be on the site:
              // find the photo by the id this phone gave it, if it is there.
              const list = await viaApi(() => api.listDevices(op.eventId), listReply)
              noteSuccess()
              const device = list.data.find((d) => d.id === serverId)
              const found = (device?.images || []).find((i) => op.clientUuid && i.client_uuid === op.clientUuid)
              if (!found) {
                await complete(op, lane, { id: null })
                break
              }
              idxref = found.idxref
            }
            const reply = await viaApi(() => api.deleteImage(serverId, idxref), objectReply)
            await complete(op, lane, reply)
            break
          }
          default:
            return await sendPhoto(op, lane, serverId)
        }
      } catch (error) {
        if (!(error instanceof ApiFail)) {
          throw error
        }

        return failure(op, lane, error.error)
      }

      return 'next'
    }

    async function sendPhoto(op, lane, serverId) {
      let got = null
      try {
        got = await photos.get(op.photoId)
      } catch {
        got = null
      }
      if (!got) {
        await outbox.markFailed(op, 'photo_unreadable', null)
        result.changed = true
        attempted.add(op.id)
        settle(op.id, { status: 'refused', error: null, code: 'photo_unreadable' })

        return 'next'
      }

      for (let attempt = 0; ; attempt += 1) {
        let reply
        let stage = 'upload'
        try {
          const key = await viaApi(() => photos.upload(got.blob))
          stage = 'attach'
          if (!canSend(op)) {
            await outbox.markQueued(op)

            return 'stop'
          }
          reply = await viaApi(() => api.attachImage(serverId, key, op.clientUuid), objectReply)
        } catch (error) {
          if (!(error instanceof ApiFail)) {
            throw error
          }
          if (stage === 'attach' && error.error?.status === 422 && attempt === 0) {
            continue
          }

          return failure(op, lane, error.error)
        }
        await complete(op, lane, reply)

        return 'next'
      }
    }

    // ---- the walk ----------------------------------------------------------

    if (paused || stopped || pausedUntil > monotonicNow()) {
      settlePending({ all: true })

      return result
    }

    while (!stopped && !paused && !offline()) {
      const next = await nextOp()
      if (!next) {
        break
      }
      const lane = await laneOf(next.op)
      const verdict = await send(next.op, lane)
      attempted.add(next.op.id)
      if (verdict === 'stop') {
        break
      }
    }

    result.touched = touched

    return result
  }

  // The lists are refetched after sending so the saved copy carries what the
  // server holds (photo ids, totals). Failing here loses nothing.
  async function refresh(eventId) {
    let saved = false
    // Whose list this is is settled when the request goes out.
    const requestOwner = outbox.ownerId()
    try {
      for (let tryNo = 0; tryNo < 2 && !saved; tryNo += 1) {
        const gen = await outbox.gen(eventId, requestOwner)
        const list = await viaApi(() => api.listDevices(eventId), listReply)
        noteSuccess()
        saved = await outbox.saveServerList(eventId, list.data, gen, requestOwner)
        if (!saved && requestOwner !== outbox.ownerId()) {
          break
        }
      }
    } catch (error) {
      if (!(error instanceof ApiFail)) {
        throw error
      }
    }
    // Refreshes the page cache; the answer is not needed here.
    try {
      await api.getEvent(eventId)
      noteSuccess()
    } catch {
      // The page cache simply stays as it was.
    }

    return saved
  }

  async function refreshAll() {
    for (const eventId of [...needsRefresh]) {
      // Left in the set when it did not take; nothing is lost.
      if (await refresh(eventId)) {
        needsRefresh.delete(eventId)
      }
    }
  }

  async function anythingSendable() {
    try {
      const ops = await outbox.ops({ mine: true })
      const refusedItems = new Set(ops.filter((o) => o.kind === 'device.create' && o.state === 'failed').map((o) => o.localId))

      return ops.some(
        (op) => op.state !== 'failed' && !refusedItems.has(op.localId) && (canSend(op) || awaitingSession(op)),
      )
    } catch {
      return false
    }
  }

  // Offline, the connectivity probe finds the signal again and kicks the
  // sender; a pass before that only fails, and each failure would mark the
  // item as possibly on the server.
  // A probe that has failed several times in a row is not trusted for ever
  // (the endpoint may be answering wrongly, or the link too slow for it): one
  // real attempt is allowed now and then, and any answer it gets puts the app
  // back online.
  let lastSuspectAt = -Infinity
  const suspectOffline = () =>
    (connectivity?.failedProbes ?? 0) >= PROBES_BEFORE_DOUBT && monotonicNow() - lastSuspectAt >= SUSPECT_EVERY_MS

  const certainlyOffline = () =>
    connectivity?.online === false && (connectivity.failedProbes ?? 0) < PROBES_BEFORE_DOUBT
  const offline = () => connectivity?.online === false && !suspectOffline()

  async function rearm() {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    if (stopped || certainlyOffline() || !isVisible() || !(await anythingSendable()) || stopped || timer !== null) {
      return
    }
    timer = setTimer(() => {
      timer = null
      kick()
    }, TIMER_MS)
  }

  async function oneRun() {
    let result
    if (offline()) {
      // Nobody should wait for an answer that cannot come.
      settlePending({ all: true })

      return
    }
    const doubted = connectivity?.online === false
    try {
      await confirmSession().catch(() => {})
      result = await pass()
      if (doubted) {
        lastSuspectAt = monotonicNow()
      }
      setProblem('storage', false)
      // Someone else signing in leaves nothing to ask them for.
      if (!result.hardStop && !(await anythingSendable())) {
        setProblem('needsSignIn', false)
        setProblem('needsConsent', false)
      }
    } catch {
      setProblem('storage', true)

      return
    }

    for (const id of result.touched || []) {
      needsRefresh.add(id)
    }

    // A refused or answered-wrongly flush is not the moment to ask again.
    if (!result.hardStop && needsRefresh.size) {
      try {
        await refreshAll()
      } catch {
        setProblem('storage', true)
      }
    }

    if (result.changed) {
      let allSent = false
      try {
        allSent = (await outbox.ops({ mine: true })).length === 0
      } catch {
        // Reported as not all sent.
      }
      safely(onChange, { events: [...(result.touched || [])], completed: result.completed, allSent })
    }
  }

  // Both can change while a run is under way: kick() asks for another, stop() ends the sender.
  const runAgain = () => again && !stopped

  async function run() {
    try {
      do {
        again = false
        await (locks ? locks.request(LOCK_NAME, () => oneRun()) : oneRun())
      } while (runAgain())
    } catch {
      // flush() never rejects.
    } finally {
      running = null
      settlePending({ all: false })
      await rearm().catch(() => {})
    }
  }

  function kick() {
    if (stopped) {
      return Promise.resolve()
    }
    if (running) {
      again = true

      return running
    }
    running = run()

    return running
  }

  // Asking to send looks for the signal first, so a wrong "offline" reading
  // does not stand in the way of a person who has said "send now".
  function flush() {
    if (connectivity?.online === false && connectivity.check) {
      return connectivity
        .check()
        .catch(() => {
          // Whatever it found, the run below decides from the state it left.
        })
        .then(() => kick())
    }

    return kick()
  }

  async function start() {
    if (started) {
      return kick()
    }
    started = true
    stopped = false
    try {
      await outbox.resetSending()
    } catch {
      setProblem('storage', true)
    }

    return kick()
  }

  function pause() {
    paused = true
  }

  function resume() {
    paused = false

    return kick()
  }

  function stop() {
    stopped = true
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    settlePending({ all: true })
  }

  return { kick, flush, start, pause, resume, stop, waitFor, noteSuccess }
}
