// What the stores call instead of DeviceAPI (and EventAPI.devices) when the
// offline layer is on. A change is written to the waiting list first and the
// sender is given a few seconds to get it to the server, so a save made with
// signal behaves as it always has; one that cannot be sent in that time comes
// back as "kept on the phone" and goes later.

import APIError from '../api/APIError.js'
import { isNoResponse } from './errors.js'
import { PhotoNotKeptError, recordPhotoAttempt } from './photos.js'

const WAIT_MS = 4000

// Everything else on DeviceAPI is read-only or website-only: handed straight on.
const PASS_THROUGH = [
  'options',
  'itemTypes',
  'categories',
  'categoryClusters',
  'brands',
  'search',
  'latestRepairedEvent',
  'uploadImage',
  'deleteImage',
]

const isObject = (v) => v !== null && typeof v === 'object'

// A refusal the sender decided on from its own checks has no server error to
// show; the form still needs something to say.
const REFUSAL_STATUS = { no_permission: 403, event_gone: 404, item_gone: 404, invalid: 422, photo_refused: 422 }

function refusalError(outcome, path, method) {
  if (outcome.error) {
    return outcome.error
  }

  return new APIError({
    status: REFUSAL_STATUS[outcome.code] ?? 422,
    data: { code: outcome.code },
    path,
    method,
  })
}

export function createOfflineDeviceApi({
  rawDevice,
  rawEvent,
  outbox,
  sync,
  photos,
  storage,
  connectivity,
  owner = () => 'guest',
  noteServedFromCache = () => {},
  noteNotSaved = () => {},
  // Told after the waiting list changed, so the counts and the toast follow.
  changed = () => {},
  now = () => Date.now(),
  waitMs = WAIT_MS,
}) {
  const api = {}

  for (const name of PASS_THROUGH) {
    api[name] = (...args) => rawDevice[name](...args)
  }

  async function notify(info) {
    try {
      await changed(info)
    } catch {
      // The save has happened; a broken listener cannot undo it.
    }
  }

  // Sends the op and waits a little for the answer.
  async function settle(op) {
    const waiting = sync.waitFor(op.id, waitMs)
    sync.kick('saved')
    const outcome = await waiting

    if (outcome.status !== 'refused') {
      return outcome
    }

    // The sender remembers a refusal per item, and an edit puts the same item
    // back in the list. A refusal that is not current (the item is waiting or
    // on its way again) is the old answer, not one to this save.
    const current = (await outbox.ops({ mine: true })).find((o) => o.id === op.id)

    return current && current.state !== 'failed' ? { status: 'pending' } : outcome
  }

  async function rowFor(eventId, { id, clientUuid }) {
    const { devices } = await outbox.readList(eventId)

    return (
      devices.find((d) => d.id === Number(id)) ||
      (clientUuid ? devices.find((d) => d.client_uuid === clientUuid) : undefined)
    )
  }

  // ---- create, update, delete ------------------------------------------------

  async function create(payload) {
    const { eventid: eventId, ...body } = payload
    const op = await outbox.addCreate(eventId, body)
    const outcome = await settle(op)

    if (outcome.status === 'done') {
      await notify({ queued: false })

      return outcome.result
    }

    if (outcome.status === 'refused') {
      await giveUp(op, outcome, '/api/v2/devices', 'POST')
    }

    const device = (await rowFor(eventId, { id: op.localId, clientUuid: op.clientUuid })) || {
      id: op.localId,
      client_uuid: op.clientUuid,
      eventid: eventId,
      ...body,
      images: [],
      sync: 'queued',
      key: op.clientUuid,
    }
    await notify({ queued: true })

    return { id: op.localId, device, stats: null, queued: true }
  }

  // The form shows the refusal and keeps what was typed, so the waiting copy
  // of this save goes. When something else waits behind it, it stays for the sheet.
  async function giveUp(op, outcome, path, method) {
    try {
      // A correction made over a waiting item puts that item back as it was;
      // anything else was only ever this save.
      if (!(op.previous && (await outbox.restore(op.id, op.previous)))) {
        await outbox.discardSilently(op.id)
      }
    } catch {
      // Left for the sheet: the person is still told below.
    }
    await notify({ queued: false })

    throw refusalError(outcome, path, method)
  }

  async function update(id, payload) {
    const { eventid: eventId, ...body } = payload
    const op = await outbox.addUpdate(eventId, id, body)
    const outcome = await settle(op)

    if (outcome.status === 'done') {
      await notify({ queued: false })

      return outcome.result
    }

    if (outcome.status === 'refused') {
      await giveUp(op, outcome, `/api/v2/devices/${id}`, 'PATCH')
    }

    const device = (await rowFor(eventId, { id, clientUuid: op.kind === 'device.create' ? op.clientUuid : null })) || {
      id: Number(id),
      eventid: eventId,
      ...body,
      sync: 'queued',
    }
    await notify({ queued: true })

    return { id, device, stats: null, queued: true }
  }

  // The store knows only the item, so the event is found from what the phone
  // holds: waiting changes first, then the saved lists.
  async function eventOf(id) {
    const wanted = Number(id)
    const mapped = wanted < 0 ? await storage.kvGet(`idmap:${wanted}`) : undefined
    const ids = new Set([wanted, ...(mapped !== undefined ? [mapped] : [])])

    for (const op of await outbox.ops({ mine: true })) {
      if (ids.has(op.deviceId) || ids.has(op.localId)) {
        return op.eventId
      }
    }

    const prefix = `${owner()}|`
    for (const list of await storage.all('eventDevices')) {
      if (list.key.startsWith(prefix) && (list.devices || []).some((d) => ids.has(d.id))) {
        return Number(list.eventId)
      }
    }

    return null
  }

  async function del(id) {
    const eventId = await eventOf(id).catch(() => null)

    if (eventId === null) {
      return rawDevice.del(id)
    }

    const op = await outbox.addDelete(eventId, id)

    // It never left the phone, so there is nothing to tell the server.
    if (!op) {
      await notify({ queued: false })

      return { id, stats: null }
    }

    const outcome = await settle(op)

    if (outcome.status === 'done') {
      await notify({ queued: false })

      return { stats: null, ...outcome.result, id: outcome.result?.id ?? id }
    }

    if (outcome.status === 'refused') {
      await giveUp(op, outcome, `/api/v2/devices/${id}`, 'DELETE')
    }

    await notify({ queued: true })

    return { id, stats: null, queued: true }
  }

  // ---- photos ---------------------------------------------------------------

  async function labelOf(eventId, deviceId) {
    try {
      const row = (await outbox.readList(eventId)).devices.find((d) => d.id === Number(deviceId))

      return [row?.item_type, row?.brand].filter(Boolean).join(', ')
    } catch {
      return ''
    }
  }

  async function addPhoto(eventId, deviceId, file) {
    // Checked before the photo is kept: a photo for no item could never be sent.
    if (deviceId === undefined || deviceId === null || deviceId === '' || Number.isNaN(Number(deviceId))) {
      throw new TypeError('A photo needs the item it belongs to.')
    }

    let kept
    try {
      kept = await photos.add(file)
    } catch (error) {
      if (error instanceof PhotoNotKeptError) {
        try {
          await recordPhotoAttempt(storage, {
            eventId: Number(eventId),
            deviceLabel: await labelOf(eventId, deviceId),
            name: file?.name ?? '',
            at: now(),
            reason: error.reason,
          })
        } catch {
          // The person is told straight away either way.
        }
        await notify({ queued: false })
      }
      throw error
    }

    let op
    try {
      op = await outbox.addPhoto(eventId, deviceId, kept.id)
    } catch (error) {
      // Nothing points at the stored photo now.
      await photos.remove?.(kept.id)
      throw error
    }

    sync.kick('photo added')
    await notify({ queued: true })

    return { opId: op.id, photoId: kept.id, queued: true }
  }

  async function removePhoto(eventId, deviceId, target) {
    const op = await outbox.removePhoto(eventId, deviceId, target)

    if (!op || typeof target.photoId === 'string') {
      // A photo that was still waiting is simply gone.
      await notify({ queued: false })

      return { queued: false }
    }

    const outcome = await settle(op)

    if (outcome.status === 'done') {
      await notify({ queued: false })

      return { queued: false }
    }

    if (outcome.status === 'refused') {
      await giveUp(op, outcome, `/api/v2/devices/${deviceId}/images/${target.idxref}`, 'DELETE')
    }

    await notify({ queued: true })

    return { queued: true }
  }

  // ---- reading the list -------------------------------------------------------

  const looksLikeList = (body) => isObject(body) && Array.isArray(body.data)

  async function devices(eventId) {
    const path = `/api/v2/events/${eventId}/devices`
    const first = await outbox.readList(eventId)
    const fromSaved = (read) => ({
      data: read.devices,
      saved: { savedAt: read.savedAt, fromCache: true },
    })

    // Known to be offline with a copy to show: no need to wait for a timeout.
    if (connectivity.online === false && first.hasServerCopy) {
      noteServedFromCache(path, first.savedAt)

      return fromSaved(first)
    }

    let failure = null
    let saved = false
    const requestOwner = outbox.ownerId()
    for (let attempt = 0; attempt < 2 && !saved; attempt += 1) {
      // A send that finishes while the request is out moves the generation on;
      // the answer would then be older than what the phone holds.
      const gen = await outbox.gen(eventId, requestOwner)

      let body
      try {
        body = await rawEvent.devices(eventId)
      } catch (error) {
        if (!isNoResponse(error)) {
          throw error
        }
        failure = error
        break
      }

      if (!looksLikeList(body)) {
        failure = new APIError({ status: null, data: null, path, method: 'GET' })
        break
      }

      saved = await outbox.saveServerList(eventId, body.data, gen, requestOwner)
      if (!saved && requestOwner !== outbox.ownerId()) {
        break
      }
    }

    const read = await outbox.readList(eventId)

    if (failure) {
      if (read.hasServerCopy) {
        noteServedFromCache(path, read.savedAt)

        return fromSaved(read)
      }

      noteNotSaved(path)

      throw failure.offline ? failure : new APIError({ status: null, data: null, path, method: 'GET', cause: failure })
    }

    return { data: read.devices, saved: { savedAt: read.savedAt, fromCache: false } }
  }

  return { ...api, create, update, del, addPhoto, removePhoto, devices }
}
