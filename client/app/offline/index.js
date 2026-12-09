// Builds the offline layer: every module with its real dependencies, wired
// together, returned as the one services object the rest of the app asks for
// (offline/runtime.js). Plain ES module: the Pinia stores, the translator and
// the platform bits arrive as arguments so a test can hand in fakes, or the
// real modules over memory storage.

import { ofetch } from 'ofetch'
import { createApiCache } from './apiCache.js'
import { createConnectivity } from './connectivity.js'
import { createDeviceOutbox } from './deviceOutbox.js'
import { createOfflineDeviceApi } from './deviceApi.js'
import { createPhotos, listPhotoAttempts } from './photos.js'
import { createPrefetch } from './prefetch.js'
import { retrySession } from './sessionBoot.js'
import { tokenIdOf } from './sessionCache.js'
import { createSyncEngine } from './sync.js'
import { newUuid } from './uuid.js'

// One request from the sender gives up after this long; the waiting item is
// simply tried again later.
const SENDER_TIMEOUT_MS = 20000
const PROBE_TIMEOUT_MS = 5000
const RESUME_REFRESH_MS = 15 * 60 * 1000
const SAVED_TOAST = 'offline-saved'
// The layer's own messages go by themselves: the status bar goes on saying
// what is waiting, and the sheet says what is saved.
const MESSAGE_MS = 6000
// Longer for the one that asks the person to do something.
const LONG_MESSAGE_MS = 10000
const LAST_SENT_KEY = 'lastSent'

const isObject = (v) => v !== null && typeof v === 'object'

export function createOffline({
  storage,
  api,
  rawApi,
  config = {},
  auth,
  session,
  offlineStore,
  devicesStore,
  eventsStore = null,
  toast,
  t = (key) => key,
  now = () => Date.now(),
  timers = {},
  native = {},
}) {
  const setTimer = timers.setTimeout ?? ((...a) => globalThis.setTimeout(...a))
  const clearTimer = timers.clearTimeout ?? ((...a) => globalThis.clearTimeout(...a))
  const sleep = timers.sleep ?? ((ms) => new Promise((resolve) => setTimer(resolve, ms)))
  const isVisible = native.isVisible ?? (() => globalThis.document?.visibilityState !== 'hidden')
  const request = native.ofetch ?? ofetch
  const makeUuid = native.newUuid ?? newUuid

  // Whoever is signed in, as far as the phone knows (a saved session is fine
  // for showing things; sending needs a live confirmation, below).
  const owner = () => tokenIdOf(auth.token) ?? 'guest'
  const userId = () => session.user?.id ?? null

  const problems = { needsSignIn: false, needsConsent: false }
  // What this person has already been told since they signed in (or the app
  // started): each of the two messages about saving ahead is said once.
  let firstSaveShown = false
  let incompleteSaid = false
  let prefetchWasRunning = false

  const services = {
    confirmedUserId: null,
    sessionPending: false,
    owner,
    userId,
  }

  // ---- the modules ------------------------------------------------------------

  const cache = createApiCache({ storage, owner, now })

  // True only for what the real endpoint returns: a captive portal's page does
  // not count as being online. Goes through ofetch directly, so a probe is
  // never reported back to connectivity as a request of the app's.
  async function probe() {
    const body = await request('/api/v2/devices/options', {
      baseURL: config.base,
      retry: 0,
      timeout: PROBE_TIMEOUT_MS,
    })

    return isObject(body) && isObject(body.data) && Array.isArray(body.data.spare_parts)
  }

  const connectivity = createConnectivity({
    probe,
    onChange: onConnectivityChange,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    isVisible,
  })

  const outbox = createDeviceOutbox({
    storage,
    userId,
    owner,
    newUuid: makeUuid,
    now,
    categories: () => devicesStore.categories?.data ?? [],
  })

  const photos = createPhotos({
    storage,
    prepare: native.prepare,
    estimate: native.estimate,
    createUpload: native.createUpload,
    apiBase: config.base,
    newUuid: makeUuid,
    now,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
  })

  // The sender uses the plain requests, with a time limit on each.
  const timedDevice = Object.create(rawApi.device)
  const timedEvent = Object.create(rawApi.event)
  timedDevice.requestTimeout = SENDER_TIMEOUT_MS
  timedEvent.requestTimeout = SENDER_TIMEOUT_MS

  const senderApi = {
    createDevice: (body) => timedDevice.create(body),
    updateDevice: (id, body) => timedDevice.update(id, body),
    deleteDevice: (id) => timedDevice.del(id),
    listDevices: (eventId) => timedEvent.devices(eventId),
    // DeviceAPI.uploadImage carries no client id; the server needs it to
    // recognise an attach it has already done.
    attachImage: (id, uploadKey, clientUuid) =>
      timedDevice.$post(`/api/v2/devices/${id}/images`, { upload_key: uploadKey, client_uuid: clientUuid }),
    deleteImage: (id, idxref) => timedDevice.deleteImage(id, idxref),
    getEvent: (id) => timedEvent.get(id),
  }

  // Nothing is sent on the strength of a saved session: only a live answer
  // from the server, in this run of the app, confirms who is signed in.
  const canSend = (op) => services.confirmedUserId !== null && services.confirmedUserId === op.userId

  // A session that could not be confirmed at start (a slow or failing answer
  // while the site is in fact reachable) is asked for again whenever the
  // sender or the app wakes up, one request at a time.
  let confirming = null
  const awaitingSession = () => !!auth.token && services.confirmedUserId === null

  function ensureSession() {
    if (!awaitingSession() || !connectivity.online) {
      return Promise.resolve()
    }
    confirming ||= retrySession(sessionDeps())
      .catch(() => {})
      .finally(() => {
        confirming = null
      })

    return confirming
  }

  const sync = createSyncEngine({
    outbox,
    photos,
    api: senderApi,
    connectivity,
    canSend,
    awaitingSession,
    confirmSession: ensureSession,
    onChange: onSent,
    onProblem,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    monotonicNow: native.monotonicNow,
    isVisible,
    locks: native.locks === undefined ? (globalThis.navigator?.locks ?? null) : native.locks,
  })

  const prefetch = createPrefetch({
    api,
    connectivity,
    storage,
    now,
    sleep,
    onChange: onPrefetch,
    canRun: () => services.confirmedUserId !== null,
    owner,
  })

  const deviceApi = createOfflineDeviceApi({
    rawDevice: rawApi.device,
    rawEvent: rawApi.event,
    outbox,
    sync,
    photos,
    storage,
    connectivity,
    owner,
    noteServedFromCache: (path, savedAt) => services.noteServedFromCache(path, savedAt),
    noteNotSaved: (path) => services.noteNotSaved(path),
    changed: onChanged,
    now,
  })

  // ---- what the screens show ----------------------------------------------------

  // The sheet groups waiting items by event name. The waiting list names an
  // event when it has a saved list of its items; otherwise the page the person
  // has open or their list of events, then the saved event page.
  async function eventNames(eventIds) {
    const names = {}

    for (const id of new Set(eventIds)) {
      const known =
        (eventsStore?.current?.data?.id === id ? eventsStore.current.data : null) ||
        (eventsStore?.myEvents?.data ?? []).find((event) => event.id === id)

      if (known?.title) {
        names[id] = known.title
        continue
      }

      try {
        names[id] = (await cache.read(`/api/v2/events/${id}`))?.body?.data?.title
      } catch {
        // Unnamed groups say "Event {id}".
      }
    }

    return names
  }

  async function refreshSummary() {
    try {
      const summary = await outbox.summary()
      const names = await eventNames(summary.items.filter((item) => !item.eventName).map((item) => item.eventId))

      offlineStore.applySummary({
        ...summary,
        items: summary.items.map((item) =>
          !item.eventName && names[item.eventId] ? { ...item, eventName: names[item.eventId] } : item,
        ),
        needsSignIn: problems.needsSignIn,
        needsConsent: problems.needsConsent,
        photoAttempts: await listPhotoAttempts(storage),
      })

      return summary
    } catch {
      return null
    }
  }

  // One message, counted in place, for everything kept for later. Only a save
  // that was kept raises it; a save that went straight through must not bring
  // it back for an item that was already waiting.
  function countSaved(summary, { raise = false } = {}) {
    const waiting = summary.waiting
    const existing = toast.toasts?.find((item) => item.key === SAVED_TOAST)

    if (waiting > 0) {
      if (raise || existing) {
        toast.upsert(
          SAVED_TOAST,
          t('client.offline.toast_saved', { n: summary.waitingItems }, summary.waitingItems),
          'info',
          { autoHide: MESSAGE_MS },
        )
      }
    } else if (existing) {
      toast.dismiss(existing.id)
    }
  }

  let failedSeen = 0

  async function onChanged({ queued }) {
    const summary = await refreshSummary()

    if (queued && summary) {
      countSaved(summary, { raise: true })
    }
  }

  async function onSent({ events = [], completed = 0, allSent = false } = {}) {
    const summary = await refreshSummary()
    const toRead = new Set(events)

    // An item refused after the wait still reads "sending" on screen; the
    // sender only names events where something went through.
    if (summary && summary.failed > failedSeen) {
      for (const item of summary.items) {
        if (item.state === 'failed') {
          toRead.add(item.eventId)
        }
      }
    }
    failedSeen = summary ? summary.failed : failedSeen

    for (const eventId of toRead) {
      Promise.resolve(devicesStore.refreshEvent(eventId)).catch(() => {})
    }

    if (summary) {
      countSaved(summary)
    }

    if (allSent && completed > 0) {
      offlineStore.markAllSent(now())
    } else if (completed > 0) {
      offlineStore.lastSentAt = now()
    }

    if (completed > 0) {
      // Kept beside the rest so the sheet can still say it after a restart.
      storage.kvSet(LAST_SENT_KEY, offlineStore.lastSentAt).catch(() => {})
    }
  }

  function onProblem(change) {
    if ('needsSignIn' in change) {
      problems.needsSignIn = change.needsSignIn
    }
    if ('needsConsent' in change) {
      problems.needsConsent = change.needsConsent
    }
    if ('storage' in change) {
      offlineStore.unavailable = change.storage
    }

    refreshSummary()
  }

  function onPrefetch(state) {
    offlineStore.setPrefetch({
      state: state.state,
      groups: state.groups,
      events: state.events,
      groupsWanted: state.groupsWanted,
      eventsWanted: state.eventsWanted,
      complete: state.complete,
      at: state.at,
    })

    // Only a run that has just ended speaks: a record read back at start-up
    // is old news, and a new run is about to begin.
    const justEnded = prefetchWasRunning && state.state !== 'running'
    prefetchWasRunning = state.state === 'running'

    if (state.firstRun && !firstSaveShown) {
      firstSaveShown = true
      toast.success(t('client.offline.first_save'), { autoHide: MESSAGE_MS })
    } else if (justEnded && state.state === 'done' && state.complete === false && !incompleteSaid) {
      // Something is missing (a call got no answer). Said once: the sheet
      // goes on showing it, and is where "Refresh my events" is.
      incompleteSaid = true
      toast.push({ message: t('client.offline.save_incomplete'), variant: 'info', autoHide: LONG_MESSAGE_MS })
    }
  }

  // ---- the session and the connection -------------------------------------------

  const sessionDeps = () => ({
    services,
    auth,
    session,
    fetchSession: async () => (await rawApi.session.fetch()).data,
  })

  async function onConnectivityChange(online) {
    offlineStore.setOnline(online)

    if (!online) {
      return
    }

    try {
      sync.kick('online')

      if (auth.token && services.confirmedUserId === null) {
        await retrySession(sessionDeps())
      }

      if (services.confirmedUserId !== null) {
        prefetch.run()
      }
    } catch {
      // The next hint or timer tries again.
    }
  }

  // Whoever is signed in became known or changed (the saved session restored
  // at start, a live answer, signing in or out): everything that depends on
  // who they are is read again. The layer starts before the session does, so
  // its first summary cannot know.
  async function sessionChanged() {
    if (userId() !== null) {
      await showSavedState()
    }

    await refreshSummary()
  }

  // What the last run of the app kept in storage: how much was saved ahead,
  // and when something was last sent.
  async function showSavedState() {
    await prefetch.load().catch(() => {})
    offlineStore.setPrefetch(prefetch.state)

    try {
      const sent = await storage.kvGet(LAST_SENT_KEY)

      if (typeof sent === 'number' && !offlineStore.lastSentAt) {
        offlineStore.lastSentAt = sent
      }
    } catch {
      // The sheet just says nothing about it.
    }
  }

  function confirmSession(id) {
    services.confirmedUserId = id
    services.sessionPending = false

    sync.kick('session confirmed').catch(() => {})
    sessionChanged().catch(() => {})

    if (connectivity.online) {
      prefetch.run().catch(() => {})
    }
  }

  // ---- what the person asks for ---------------------------------------------------

  async function sendNow() {
    if (auth.token && services.confirmedUserId === null && connectivity.online) {
      await retrySession(sessionDeps()).catch(() => {})
    }

    await sync.flush()
    // The sender reports its result without being waited for; the sheet must
    // read the final state when the button finishes.
    await refreshSummary()
  }

  async function retry(opId) {
    await outbox.retry(opId)
    await refreshSummary()
    sync.kick('retry').catch(() => {})
  }

  async function discard(opId) {
    const op = (await outbox.ops({ mine: true })).find((o) => o.id === opId)
    const done = await outbox.discard(opId)

    await refreshSummary()

    if (op) {
      Promise.resolve(devicesStore.refreshEvent(op.eventId)).catch(() => {})
    }

    // Discarding an item that may have reached the server leaves a delete.
    sync.kick('discard').catch(() => {})

    return done
  }

  // ---- signing out ------------------------------------------------------------------

  async function wipeKv(keep) {
    for (const row of await storage.all('kv')) {
      if (typeof row.key === 'string' && keep(row.key)) {
        await storage.kvDel(row.key)
      }
    }
  }

  // What was saved for reading, and the record of photos that were not kept,
  // belong to whoever was signed in; the waiting items are left alone. Used
  // when the site refuses the token as well as on sign out.
  async function forgetReadingCopies() {
    await storage.clear('cache')
    await storage.clear('eventDevices')
    await wipeKv((key) => ['session', 'prefetch', 'photoAttempts', LAST_SENT_KEY].includes(key))

    prefetch.reset()
    offlineStore.lastSentAt = null
    offlineStore.photoAttempts = []
    offlineStore.clearPageNotes()

    // The next person to sign in is told about their own saved copies.
    firstSaveShown = false
    incompleteSaid = false
    prefetchWasRunning = false
  }

  // What was saved for reading always goes. Waiting items go only when the
  // person chose to lose them, and then only their own: another person's
  // waiting items are not this person's to throw away.
  async function onSignOut({ keepUnsent = true, userId: leaving = null } = {}) {
    services.confirmedUserId = null
    services.sessionPending = false

    await forgetReadingCopies()

    if (!keepUnsent) {
      for (const op of await outbox.ops()) {
        if (op.userId === leaving) {
          await storage.del('outbox', op.id)
        }
      }

      if ((await outbox.ops()).length === 0) {
        await wipeKv((key) => key.startsWith('idmap:'))
      }
    }

    const left = await outbox.ops()
    await photos.reap(left.map((op) => op.photoId).filter(Boolean))

    await refreshSummary()
  }

  // ---- hints from the app and the phone -----------------------------------------

  function resume() {
    connectivity.hint('resume')
    sync.resume().catch(() => {})

    const last = prefetch.state.at

    if (services.confirmedUserId !== null && (!last || now() - last > RESUME_REFRESH_MS)) {
      prefetch.run().catch(() => {})
    }
  }

  function pause() {
    sync.pause()
  }

  // ---- start and stop ------------------------------------------------------------------

  // Waits only for what is on the phone. Sending and the first look at the
  // connection carry on in the background.
  async function start() {
    offlineStore.enabled = true

    try {
      await cache.prune()
    } catch {
      // Old copies simply stay a little longer.
    }

    try {
      const ops = await outbox.ops()
      await photos.reap(ops.map((op) => op.photoId).filter(Boolean))
    } catch {
      // Unreferenced photos are tidied next time.
    }

    await sessionChanged()

    sync.start().catch(() => {})
    connectivity.start()
  }

  function stop() {
    sync.stop()
    connectivity.stop()
  }

  return Object.assign(services, {
    storage,
    connectivity,
    cache,
    outbox,
    photos,
    // The store's buttons call these.
    sync: Object.assign(Object.create(sync), { sendNow, retry, discard }),
    prefetch: Object.assign(Object.create(prefetch), { refresh: () => prefetch.run({ force: true }) }),
    deviceApi,
    confirmSession,
    sessionChanged,
    noteServedFromCache: (path, savedAt) => offlineStore.noteServedFromCache(savedAt),
    noteNotSaved: () => offlineStore.noteNotSaved(),
    onSignOut,
    forgetReadingCopies,
    resume,
    pause,
    start,
    stop,
  })
}
