// The waiting list of item changes. Everything added, edited, deleted or
// photographed without a signal lives here until the sync engine has sent it.
// Every operation that changes the list is ONE storage transaction over every
// store it touches, so a crash or a second tab can never see half a change.
// Inside a transaction only tx.* calls are awaited: anything else would let
// IndexedDB commit early.

import { applyOutbox, laneKeyOf, payloadToRow } from './deviceRows.js'

export { applyOutbox, payloadToRow }

export const MAX_PHOTOS = 5

export class PhotoLimitError extends Error {
  constructor(message = 'An item can have at most 5 photos') {
    super(message)
    this.name = 'PhotoLimitError'
  }
}

export class BusyError extends Error {
  constructor(message = 'That change is being sent right now') {
    super(message)
    this.name = 'BusyError'
  }
}

const TOUCHED = ['outbox', 'kv', 'photos', 'eventDevices']
const IDMAP = 'idmap:'

// eventid and client_uuid are added when the request is sent.
function cleanPayload(payload) {
  const copy = { ...(payload || {}) }
  delete copy.eventid
  delete copy.client_uuid

  return copy
}

function labelOf(payload, row) {
  const source = payload?.item_type || payload?.brand ? payload : row

  return [source?.item_type, source?.brand].filter(Boolean).join(', ')
}

export function createDeviceOutbox({
  storage,
  userId,
  owner = 'guest',
  newUuid,
  now = () => Date.now(),
  categories = () => [],
}) {
  const ownerId = () => (typeof owner === 'function' ? owner() : owner)
  // The route gives a string and the event object a number; both must reach
  // the same list, so ids are numbers wherever they are stored or compared.
  const listKey = (eventId, forOwner = ownerId()) => `${forOwner}|${Number(eventId)}`
  const run = (mode, fn) => storage.transact(TOUCHED, mode, fn)

  // Photos sent since the app started, by the id the screen knows them by. A
  // photo can be sent between being shown as waiting and being removed.
  const sentPhotos = new Map()

  // ---- reading inside a transaction -------------------------------------

  async function allOps(tx) {
    return (await tx.all('outbox')).sort((a, b) => a.seq - b.seq)
  }

  async function readIdMap(tx) {
    const map = {}
    for (const rec of await tx.all('kv')) {
      if (typeof rec.key === 'string' && rec.key.startsWith(IDMAP)) {
        map[rec.key.slice(IDMAP.length)] = rec.value
      }
    }

    return map
  }

  async function counter(tx, key, start, step) {
    const last = (await tx.get('kv', key))?.value
    const next = last === undefined ? start : last + step
    await tx.put('kv', { key, value: next })

    return next
  }

  // A reference from the screen is a server id (positive) or a local id
  // (negative). A local id that has since become a server item is filed under
  // the server id.
  function resolveRef(ref, idMap) {
    const id = Number(ref)
    if (id < 0 && idMap[id] !== undefined) {
      return { deviceId: idMap[id], localId: id, laneKey: idMap[id] }
    }

    return id < 0
      ? { deviceId: null, localId: id, laneKey: id }
      : { deviceId: id, localId: null, laneKey: id }
  }

  const sameLane = (op, laneKey, idMap, user) =>
    op.userId === user && laneKeyOf(op, idMap) === laneKey

  async function savedRow(tx, eventId, laneKey, clientUuid) {
    const rec = await tx.get('eventDevices', listKey(eventId))

    return (rec?.devices || []).find((d) => d.id === laneKey || (clientUuid && d.client_uuid === clientUuid))
  }

  async function removeOp(tx, op) {
    await tx.del('outbox', op.id)
    if (op.kind === 'photo.add' && op.photoId) {
      await tx.del('photos', op.photoId)
    }
  }

  function newOp(user, seq, eventId, fields) {
    const at = now()

    return {
      id: newUuid(),
      seq,
      userId: user,
      eventId: Number(eventId),
      kind: null,
      deviceId: null,
      localId: null,
      clientUuid: null,
      payload: null,
      photoId: null,
      idxref: null,
      state: 'queued',
      mayBeOnServer: false,
      cancelled: false,
      attempts: 0,
      refusals: 0,
      lastError: null,
      createdAt: at,
      updatedAt: at,
      ...fields,
    }
  }

  // The saved list's change counter. A finished send bumps it so a slow GET
  // that started earlier cannot put an older list on top. With no saved list
  // yet, only the counter is kept.
  async function bumpGen(tx, eventId, edit) {
    const key = listKey(eventId)
    const rec = (await tx.get('eventDevices', key)) || {
      key,
      eventId,
      savedAt: null,
      gen: 0,
      devices: null,
    }
    if (edit && rec.devices) {
      rec.devices = edit(rec.devices)
    }
    rec.gen = (rec.gen || 0) + 1
    await tx.put('eventDevices', rec)
  }

  const replaceRow = (devices, device) => {
    const at = devices.findIndex((d) => d.id === device.id || (device.client_uuid && d.client_uuid === device.client_uuid))
    if (at < 0) {
      return null
    }

    return devices.map((d, i) => (i === at ? device : d))
  }

  // ---- adding ----------------------------------------------------------

  async function addCreate(eventId, payload) {
    const user = userId()

    return run('readwrite', async (tx) => {
      const seq = await counter(tx, 'seq', 1, 1)
      const localId = await counter(tx, 'localSeq', -1, -1)
      const op = newOp(user, seq, eventId, {
        kind: 'device.create',
        localId,
        clientUuid: newUuid(),
        payload: cleanPayload(payload),
      })
      await tx.put('outbox', op)

      return op
    })
  }

  // What an edit made in place overwrites, so a refused edit can put it back.
  const foldOf = (op) => ({
    payload: op.payload,
    state: op.state,
    lastError: op.lastError,
    refusals: op.refusals,
  })

  async function addUpdate(eventId, deviceRef, payload) {
    const user = userId()

    return run('readwrite', async (tx) => {
      const idMap = await readIdMap(tx)
      const ref = resolveRef(deviceRef, idMap)
      const lane = (await allOps(tx)).filter((o) => sameLane(o, ref.laneKey, idMap, user))
      const body = cleanPayload(payload)

      // A create that has never been sent can simply be rewritten.
      const create = lane.find((o) => o.kind === 'device.create')
      if (create && !create.cancelled && create.state !== 'sending' && !create.mayBeOnServer) {
        for (const o of lane) {
          if (o.kind === 'device.update' && o.state !== 'sending') {
            await tx.del('outbox', o.id)
          }
        }
        const previous = foldOf(create)
        Object.assign(create, { payload: body, state: 'queued', lastError: null, refusals: 0, updatedAt: now() })
        await tx.put('outbox', create)

        return { ...create, previous }
      }

      // Editing a waiting or failed update replaces it; one in flight is left
      // alone and the new edit queues behind it.
      const open = lane.filter((o) => o.kind === 'device.update' && o.state !== 'sending' && !o.cancelled).pop()
      if (open) {
        const previous = foldOf(open)
        Object.assign(open, { payload: body, state: 'queued', lastError: null, refusals: 0, updatedAt: now() })
        await tx.put('outbox', open)

        return { ...open, previous }
      }

      const op = newOp(user, await counter(tx, 'seq', 1, 1), eventId, {
        kind: 'device.update',
        deviceId: ref.deviceId,
        localId: ref.deviceId === null ? ref.localId : null,
        payload: body,
      })
      await tx.put('outbox', op)

      return op
    })
  }

  // The name of the item a lane is about: the newest payload that names it,
  // else the saved row.
  function laneLabel(lane, row) {
    const named = [...lane].reverse().find((o) => o.payload && (o.payload.item_type || o.payload.brand))

    return labelOf(named?.payload, row)
  }

  // Take every op of a lane off the list (those in flight are marked
  // cancelled instead) and report what was removed.
  async function clearLane(tx, ops) {
    let removedCreate = null
    let sendingCreate = false
    for (const o of ops) {
      if (o.state === 'sending') {
        o.cancelled = true
        o.updatedAt = now()
        await tx.put('outbox', o)
        if (o.kind === 'device.create') {
          sendingCreate = true
        }
      } else {
        await removeOp(tx, o)
        if (o.kind === 'device.create') {
          removedCreate = o
        }
      }
    }

    return { removedCreate, sendingCreate }
  }

  async function addDelete(eventId, deviceRef) {
    const user = userId()

    return run('readwrite', async (tx) => {
      const idMap = await readIdMap(tx)
      const ops = await allOps(tx)
      let ref = resolveRef(deviceRef, idMap)

      // A create whose reply was lost shows up in the saved list under its
      // server id. Delete it through the create, which is still waiting, so
      // that it is not sent again after the delete.
      if (ref.deviceId !== null && ref.localId === null) {
        const uuid = (await savedRow(tx, eventId, ref.laneKey))?.client_uuid
        const waiting = uuid && ops.find((o) => o.kind === 'device.create' && o.userId === user && o.clientUuid === uuid)
        if (waiting) {
          ref = resolveRef(waiting.localId, idMap)
        }
      }
      const lane = ops.filter((o) => sameLane(o, ref.laneKey, idMap, user))

      // Already on its way out: leave the delete that is there.
      const existing = lane.find((o) => o.kind === 'device.delete' && !o.cancelled)
      if (existing) {
        return existing
      }

      // The delete outlives the lane it removes, so keep the item's name for the sheet.
      const label = laneLabel(lane, await savedRow(tx, eventId, ref.laneKey))
      const { removedCreate, sendingCreate } = await clearLane(tx, lane)

      if (ref.deviceId !== null) {
        const op = newOp(user, await counter(tx, 'seq', 1, 1), eventId, {
          kind: 'device.delete',
          deviceId: ref.deviceId,
          localId: ref.localId,
          label,
        })
        await tx.put('outbox', op)

        return op
      }

      const create = removedCreate || lane.find((o) => o.kind === 'device.create')
      const mayBeOnServer = sendingCreate || !!create?.mayBeOnServer
      if (!create || !mayBeOnServer) {
        // It never left the phone: nothing to tell the server.
        return null
      }

      const op = newOp(user, await counter(tx, 'seq', 1, 1), eventId, {
        kind: 'device.delete',
        localId: ref.localId,
        clientUuid: create.clientUuid,
        label,
      })
      await tx.put('outbox', op)

      return op
    })
  }

  async function addPhoto(eventId, deviceRef, photoId) {
    const user = userId()

    return run('readwrite', async (tx) => {
      const idMap = await readIdMap(tx)
      const ref = resolveRef(deviceRef, idMap)
      const lane = (await allOps(tx)).filter((o) => sameLane(o, ref.laneKey, idMap, user) && !o.cancelled)
      const create = lane.find((o) => o.kind === 'device.create')
      const row = await savedRow(tx, eventId, ref.laneKey, create?.clientUuid)

      const waitingRemoved = lane.filter((o) => o.kind === 'photo.remove').length
      const waitingAdded = lane.filter((o) => o.kind === 'photo.add').length
      const have = Math.max(0, (row?.images?.length || 0) - waitingRemoved) + waitingAdded
      if (have >= MAX_PHOTOS) {
        throw new PhotoLimitError()
      }

      const op = newOp(user, await counter(tx, 'seq', 1, 1), eventId, {
        kind: 'photo.add',
        deviceId: ref.deviceId,
        localId: ref.deviceId === null ? ref.localId : null,
        clientUuid: newUuid(),
        photoId,
      })
      await tx.put('outbox', op)

      return op
    })
  }

  // The photo is, or may be, on the server: leave a removal that finds it by
  // the id this phone gave it.
  async function removeSentPhoto(tx, eventId, sent) {
    const waiting = (await allOps(tx)).find((o) => o.kind === 'photo.remove' && o.clientUuid === sent.clientUuid)
    if (waiting) {
      return waiting
    }

    const op = newOp(sent.userId, await counter(tx, 'seq', 1, 1), eventId, {
      kind: 'photo.remove',
      deviceId: sent.deviceId,
      localId: sent.localId,
      clientUuid: sent.clientUuid,
    })
    await tx.put('outbox', op)

    return op
  }

  async function removePhoto(eventId, deviceRef, { photoId, idxref } = {}) {
    const user = userId()

    return run('readwrite', async (tx) => {
      if (photoId !== undefined && photoId !== null) {
        const op = (await allOps(tx)).find((o) => o.kind === 'photo.add' && o.photoId === photoId && o.userId === user)
        if (!op) {
          await tx.del('photos', photoId)
          const sent = sentPhotos.get(photoId)

          // Already removed, or not this person's.
          if (!sent || sent.userId !== user) {
            return null
          }

          return removeSentPhoto(tx, eventId, sent)
        }
        if (op.state === 'sending') {
          throw new BusyError()
        }
        await removeOp(tx, op)
        if (!op.mayBeOnServer) {
          return op
        }

        return removeSentPhoto(tx, eventId, op)
      }

      const idMap = await readIdMap(tx)
      const ref = resolveRef(deviceRef, idMap)
      if (ref.deviceId === null) {
        throw new Error('That item is not on the server yet, so it has no saved photos')
      }
      const same = (await allOps(tx)).find(
        (o) => o.kind === 'photo.remove' && o.idxref === idxref && sameLane(o, ref.laneKey, idMap, user) && !o.cancelled,
      )
      if (same) {
        return same
      }

      const op = newOp(user, await counter(tx, 'seq', 1, 1), eventId, {
        kind: 'photo.remove',
        deviceId: ref.deviceId,
        idxref,
      })
      await tx.put('outbox', op)

      return op
    })
  }

  // ---- giving up and retrying -----------------------------------------

  async function retry(opId) {
    return run('readwrite', async (tx) => {
      const op = await tx.get('outbox', opId)
      if (!op || op.state !== 'failed') {
        return null
      }
      Object.assign(op, { state: 'queued', refusals: 0, lastError: null, updatedAt: now() })
      await tx.put('outbox', op)

      return op
    })
  }

  // Removes a failed op. Everything else waiting for an item needs the item to
  // exist, so a create takes its whole lane with it; an edit or a photo goes
  // alone. A create that may have reached the server leaves a
  // delete-by-client_uuid so no copy is left behind.
  async function dropFailed(tx, opId, { alone }) {
    const op = await tx.get('outbox', opId)
    if (!op || op.state === 'sending') {
      return false
    }
    const idMap = await readIdMap(tx)
    const key = laneKeyOf(op, idMap)
    const lane = (await allOps(tx)).filter((o) => sameLane(o, key, idMap, op.userId))
    const isCreate = op.kind === 'device.create'
    const doomed = isCreate ? lane.filter((o) => o.seq >= op.seq) : [op]
    if (alone && isCreate && lane.length !== 1) {
      return false
    }

    const label = laneLabel(doomed, null)
    await clearLane(tx, doomed)
    if (isCreate && op.mayBeOnServer) {
      const del = newOp(op.userId, await counter(tx, 'seq', 1, 1), op.eventId, {
        kind: 'device.delete',
        localId: op.localId,
        clientUuid: op.clientUuid,
        label,
      })
      await tx.put('outbox', del)
    }

    return true
  }

  // A correction made in place over a waiting item was refused: the item goes
  // back to what it was before the edit rather than being lost with it.
  async function restore(opId, previous) {
    return run('readwrite', async (tx) => {
      const op = await tx.get('outbox', opId)
      if (!op || op.state !== 'failed') {
        return false
      }
      Object.assign(op, { ...previous, updatedAt: now() })
      await tx.put('outbox', op)

      return true
    })
  }

  async function discard(opId) {
    return run('readwrite', async (tx) => {
      const op = await tx.get('outbox', opId)
      if (!op || op.state !== 'failed') {
        return false
      }

      return dropFailed(tx, opId, { alone: false })
    })
  }

  // For the form that shows a refusal itself: the person has been told, so
  // the op goes without a trace, but only when nothing else depends on it.
  async function discardSilently(opId) {
    return run('readwrite', (tx) => dropFailed(tx, opId, { alone: true }))
  }

  // ---- the saved server list ---------------------------------------------

  async function gen(eventId, forOwner = ownerId()) {
    return (await storage.get('eventDevices', listKey(eventId, forOwner)))?.gen || 0
  }

  // requestOwner is who was signed in when the request went out: an answer
  // that comes back after someone else signed in is not theirs to keep.
  async function saveServerList(eventId, devices, expectedGen, requestOwner = ownerId()) {
    return run('readwrite', async (tx) => {
      if (requestOwner !== ownerId()) {
        return false
      }
      const key = listKey(eventId, requestOwner)
      const rec = await tx.get('eventDevices', key)
      const current = rec?.gen || 0
      if (expectedGen !== undefined && expectedGen !== current) {
        return false
      }
      await tx.put('eventDevices', { key, eventId: Number(eventId), savedAt: now(), gen: current, devices })

      return true
    })
  }

  async function readList(eventId) {
    const user = userId()
    const { rec, ops, idMap } = await run('readonly', async (tx) => ({
      rec: await tx.get('eventDevices', listKey(eventId)),
      ops: (await allOps(tx)).filter((o) => o.eventId === Number(eventId)),
      idMap: await readIdMap(tx),
    }))
    const devices = applyOutbox(rec?.devices || [], ops, { idMap, categories: categories(), userId: user })

    return {
      devices,
      savedAt: rec?.devices ? rec.savedAt : null,
      hasServerCopy: !!rec?.devices,
      waiting: devices.filter((d) => d.sync).length,
      gen: rec?.gen || 0,
    }
  }

  // ---- finishing --------------------------------------------------------

  // Whether the person deleted the item while this op was in flight is only
  // known from the stored op: the engine's copy is from before the request.
  async function isCancelled(tx, op) {
    const fresh = await tx.get('outbox', op.id)

    return fresh ? fresh.cancelled : op.cancelled
  }

  async function completeCreate(op, device) {
    return run('readwrite', async (tx) => {
      await tx.put('kv', { key: IDMAP + op.localId, value: device.id })
      if (!(await isCancelled(tx, op))) {
        await bumpGen(tx, op.eventId, (list) => replaceRow(list, device) || [...list, device])
      } else {
        await bumpGen(tx, op.eventId, null)
      }
      await tx.del('outbox', op.id)
    })
  }

  async function completeUpdate(op, device) {
    return run('readwrite', async (tx) => {
      if (!(await isCancelled(tx, op))) {
        await bumpGen(tx, op.eventId, (list) => replaceRow(list, device) || list)
      }
      await tx.del('outbox', op.id)
    })
  }

  async function completeDelete(op, serverId = null) {
    return run('readwrite', async (tx) => {
      const id = serverId ?? op.deviceId ?? (await tx.get('kv', IDMAP + op.localId))?.value ?? null
      await bumpGen(tx, op.eventId, (list) =>
        list.filter((d) => !((id !== null && d.id === id) || (op.clientUuid && d.client_uuid === op.clientUuid))),
      )
      await tx.del('outbox', op.id)
    })
  }

  async function completePhotoAdd(op) {
    // First, so that a removal never finds the photo in neither place.
    sentPhotos.set(op.photoId, op)

    return run('readwrite', async (tx) => {
      await bumpGen(tx, op.eventId, null)
      await removeOp(tx, op)
    })
  }

  async function completePhotoRemove(op) {
    return run('readwrite', async (tx) => {
      const id = op.deviceId ?? (await tx.get('kv', IDMAP + op.localId))?.value ?? null
      await bumpGen(tx, op.eventId, (list) =>
        list.map((d) => (d.id === id ? { ...d, images: (d.images || []).filter((i) => i.idxref !== op.idxref) } : d)),
      )
      await tx.del('outbox', op.id)
    })
  }

  // ---- marks ------------------------------------------------------------

  // Each mark reads the op afresh: the person may have edited or deleted it
  // since the engine picked it up. A cancelled op's failure ends it, because
  // the delete queued behind it covers whatever reached the server.
  async function mark(opId, change, { endsCancelled = false } = {}) {
    return run('readwrite', async (tx) => {
      const op = await tx.get('outbox', opId)
      if (!op) {
        return null
      }
      if (endsCancelled && op.cancelled) {
        await removeOp(tx, op)

        return null
      }
      change(op)
      op.updatedAt = now()
      await tx.put('outbox', op)

      return op
    })
  }

  const markSending = (op) =>
    mark(op.id, (o) => {
      o.state = 'sending'
      o.attempts += 1
      if (o.kind === 'device.create' || o.kind === 'photo.add') {
        o.mayBeOnServer = true
      }
    })

  // error: { code, status }. A 408 or 5xx counts towards the refusals that
  // eventually make an op "failed"; no answer at all counts for nothing.
  const markQueued = (op, error) =>
    mark(op.id, (o) => {
      o.state = 'queued'
      if (error) {
        o.lastError = { code: error.code ?? null, status: error.status ?? null, at: now() }
        if (error.status === 408 || error.status >= 500) {
          o.refusals += 1
        }
      }
    })

  const markFailed = (op, code, status = null) =>
    mark(
      op.id,
      (o) => {
        o.state = 'failed'
        o.lastError = { code, status, at: now() }
      },
      { endsCancelled: true },
    )

  const markRefused = (op, code, status = null) =>
    mark(
      op.id,
      (o) => {
        o.state = 'failed'
        o.mayBeOnServer = false
        o.lastError = { code, status, at: now() }
      },
      { endsCancelled: true },
    )

  async function resetSending() {
    return run('readwrite', async (tx) => {
      for (const op of await tx.all('outbox')) {
        if (op.state === 'sending') {
          op.state = 'queued'
          await tx.put('outbox', op)
        }
      }
    })
  }

  async function resolveServerId(op) {
    if (op.deviceId !== null && op.deviceId !== undefined) {
      return op.deviceId
    }
    if (op.localId === null || op.localId === undefined) {
      return null
    }

    return (await storage.kvGet(IDMAP + op.localId)) ?? null
  }

  // ---- reading for the engine and the screen -------------------------------

  /** Every op in seq order (the engine checks whose each one is); `mine` limits to the signed-in user. */
  async function ops({ eventId, mine = false } = {}) {
    const user = userId()
    const all = await storage.transact(['outbox'], 'readonly', (tx) => allOps(tx))

    return all.filter((o) => (eventId === undefined || o.eventId === Number(eventId)) && (!mine || o.userId === user))
  }

  async function summary() {
    const user = userId()
    const { all, idMap, lists } = await run('readonly', async (tx) => ({
      all: (await allOps(tx)).filter((o) => !o.cancelled),
      idMap: await readIdMap(tx),
      lists: await tx.all('eventDevices'),
    }))
    const prefix = `${ownerId()}|`
    const rowsOf = lists.filter((l) => l.key.startsWith(prefix) && l.devices)
    const mine = all.filter((o) => o.userId === user)

    const rowFor = (op) => {
      const laneKey = laneKeyOf(op, idMap)
      const list = rowsOf.find((l) => Number(l.eventId) === op.eventId)?.devices || []

      return list.find((d) => d.id === laneKey || (op.clientUuid && op.kind !== 'photo.add' && d.client_uuid === op.clientUuid))
    }

    // Device rows carry the name of their event.
    const nameOf = (eventId) =>
      rowsOf.find((l) => Number(l.eventId) === eventId)?.devices.find((d) => d.eventtitle)?.eventtitle

    const items = mine.map((op) => {
      const key = laneKeyOf(op, idMap)
      const eventName = nameOf(op.eventId)
      const lane = mine.filter((o) => laneKeyOf(o, idMap) === key)
      const withPayload = [...lane].reverse().find((o) => o.payload && (o.payload.item_type || o.payload.brand))

      return {
        opId: op.id,
        eventId: op.eventId,
        kind: op.kind,
        label: labelOf(op.payload, null) || labelOf(withPayload?.payload, null) || op.label || labelOf(null, rowFor(op)),
        state: op.state,
        code: op.lastError?.code ?? null,
        photoCount: lane.filter((o) => o.kind === 'photo.add').length,
        ...(eventName ? { eventName } : {}),
      }
    })

    const sending = mine.filter((o) => o.state === 'sending').length
    const failed = mine.filter((o) => o.state === 'failed').length

    // What a person counts is items: a photo belongs to its item, and an edit
    // is that same item.
    const itemsWhere = (test) => new Set(mine.filter(test).map((o) => laneKeyOf(o, idMap))).size

    return {
      // Not yet sent and still going to be: queued plus in flight. Failed ones are counted apart.
      waiting: mine.length - failed,
      sending,
      failed,
      waitingItems: itemsWhere((o) => o.state !== 'failed'),
      failedItems: itemsWhere((o) => o.state === 'failed'),
      unsentItems: itemsWhere(() => true),
      otherUsers: all.some((o) => o.userId !== user),
      items,
    }
  }

  return {
    addCreate,
    addUpdate,
    addDelete,
    addPhoto,
    removePhoto,
    retry,
    discard,
    discardSilently,
    restore,
    saveServerList,
    gen,
    ownerId,
    readList,
    summary,
    ops,
    completeCreate,
    completeUpdate,
    completeDelete,
    completePhotoAdd,
    completePhotoRemove,
    markSending,
    markQueued,
    markFailed,
    markRefused,
    resetSending,
    resolveServerId,
  }
}
