import 'fake-indexeddb/auto'
import { describe, expect, it, afterEach } from 'vitest'
import { openIdbStorage } from '../../app/offline/storage.js'
import { PhotoLimitError, BusyError } from '../../app/offline/deviceOutbox.js'
import { harness, laptop, serverRow } from './outboxHarness.js'

const all = (h) => h.storage.all('outbox')

describe('adding changes while there is no signal', () => {
  it('add, edit twice, delete: nothing is left and nothing is sent', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'Beta' }))
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'Gamma' }))
    expect(await all(h)).toHaveLength(1)

    expect(await h.outbox.addDelete(5, created.localId)).toBeNull()
    expect(await all(h)).toEqual([])
  })

  it('edits of an unsent create rewrite its payload and clear an earlier refusal', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop({ eventid: 9, client_uuid: 'x' }))
    expect(created.payload.eventid).toBeUndefined()
    expect(created.payload.client_uuid).toBeUndefined()

    await h.outbox.markSending(created)
    await h.outbox.markRefused(created, 'invalid', 422)
    expect((await all(h))[0]).toMatchObject({ state: 'failed', mayBeOnServer: false })

    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'Fixed' }))
    const [op] = await all(h)
    expect(op).toMatchObject({ kind: 'device.create', state: 'queued', lastError: null })
    expect(op.payload.brand).toBe('Fixed')
  })

  it('an edit after the create was sent becomes a separate update', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markQueued(created) // no answer came back
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'Beta' }))

    const ops = await all(h)
    expect(ops.map((o) => o.kind).sort()).toEqual(['device.create', 'device.update'])
    expect(ops.find((o) => o.kind === 'device.create').payload.brand).toBe('Acme')
    expect(ops.find((o) => o.kind === 'device.update').localId).toBe(created.localId)
  })

  it('an edit while the create is in flight is appended; a second replaces that one, never the one in flight', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'One' }))
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'Two' }))

    const ops = await all(h)
    expect(ops).toHaveLength(2)
    expect(ops.find((o) => o.kind === 'device.create')).toMatchObject({ state: 'sending', payload: { brand: 'Acme' } })
    expect(ops.find((o) => o.kind === 'device.update').payload.brand).toBe('Two')
  })

  it('a second edit of a server item replaces the waiting update; fixing a failed one requeues it', async () => {
    const h = harness()
    await h.outbox.addUpdate(5, 40, laptop({ brand: 'One' }))
    await h.outbox.addUpdate(5, 40, laptop({ brand: 'Two' }))
    let ops = await all(h)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ deviceId: 40, payload: { brand: 'Two' } })

    await h.outbox.markRefused(ops[0], 'invalid', 422)
    await h.outbox.addUpdate(5, 40, laptop({ brand: 'Three' }))
    ops = await all(h)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ state: 'queued', lastError: null, payload: { brand: 'Three' } })
  })

  it('an edit while an update is in flight is appended', async () => {
    const h = harness()
    const first = await h.outbox.addUpdate(5, 40, laptop({ brand: 'One' }))
    await h.outbox.markSending(first)
    await h.outbox.addUpdate(5, 40, laptop({ brand: 'Two' }))

    const ops = await all(h)
    expect(ops).toHaveLength(2)
    expect(ops.find((o) => o.id === first.id)).toMatchObject({ state: 'sending', payload: { brand: 'One' } })
  })

  it('a local id that already has a server id is filed under the server id', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.completeCreate(created, serverRow(90, { client_uuid: created.clientUuid }))

    const upd = await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'After' }))
    expect(upd).toMatchObject({ deviceId: 90, localId: null })
    const photo = await h.outbox.addPhoto(5, created.localId, 'p1')
    expect(photo.deviceId).toBe(90)
    const del = await h.outbox.addDelete(5, created.localId)
    expect(del).toMatchObject({ kind: 'device.delete', deviceId: 90 })
    // the waiting edit and photo of that item went with it
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })

  it('sequence numbers and local ids count up and down without repeats', async () => {
    const h = harness()
    const a = await h.outbox.addCreate(5, laptop())
    const b = await h.outbox.addCreate(5, laptop())
    expect(b.seq).toBeGreaterThan(a.seq)
    expect(a.localId).toBe(-1)
    expect(b.localId).toBe(-2)
    expect(a.userId).toBe(7)
  })

  it('50 creates at once get 50 different seq values and local ids', async () => {
    const h = harness()
    const made = await Promise.all(Array.from({ length: 50 }, () => h.outbox.addCreate(5, laptop())))
    expect(new Set(made.map((o) => o.seq)).size).toBe(50)
    expect(new Set(made.map((o) => o.localId)).size).toBe(50)
    expect(new Set(made.map((o) => o.clientUuid)).size).toBe(50)
    expect(await all(h)).toHaveLength(50)
  })
})

describe('deleting', () => {
  it('a server item: its waiting changes go, its stored photos go, one delete is queued', async () => {
    const h = harness()
    await h.outbox.addUpdate(5, 40, laptop())
    await h.storage.put('photos', { id: 'p1', size: 1 })
    await h.outbox.addPhoto(5, 40, 'p1')
    await h.outbox.addUpdate(5, 41, laptop()) // another item: untouched

    const del = await h.outbox.addDelete(5, 40)
    expect(del).toMatchObject({ kind: 'device.delete', deviceId: 40 })
    const ops = await all(h)
    expect(ops.map((o) => [o.kind, o.deviceId]).sort()).toEqual([
      ['device.delete', 40],
      ['device.update', 41],
    ])
    expect(await h.storage.get('photos', 'p1')).toBeUndefined()
  })

  it('a local item whose create may have reached the server is deleted by looking it up', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markQueued(created) // no answer: it may be on the server

    const del = await h.outbox.addDelete(5, created.localId)
    expect(del).toMatchObject({ kind: 'device.delete', localId: created.localId, clientUuid: created.clientUuid, deviceId: null })
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })

  it('deleting the saved row of a create whose reply was lost removes the create and deletes by client id', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markQueued(created)
    await h.storage.put('eventDevices', {
      key: 'tok1|5',
      devices: [serverRow(101, { client_uuid: created.clientUuid })],
    })

    const del = await h.outbox.addDelete(5, 101)
    expect(del).toMatchObject({ kind: 'device.delete', deviceId: null, clientUuid: created.clientUuid })
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })

  it('removing a waiting photo that may be on the server leaves a removal by client id', async () => {
    const h = harness()
    await h.storage.put('photos', { id: 'p1' })
    const add = await h.outbox.addPhoto(5, 100, 'p1')
    await h.outbox.markSending(add)
    await h.outbox.markQueued(add) // no answer: it may be attached

    await h.outbox.removePhoto(5, 100, { photoId: 'p1' })
    const ops = await all(h)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ kind: 'photo.remove', deviceId: 100, idxref: null, clientUuid: add.clientUuid })
  })

  it('a local item whose create is in flight: the create is marked cancelled, a lookup-delete queues behind it', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'x' }))

    await h.outbox.addDelete(5, created.localId)
    const ops = await all(h)
    expect(ops.find((o) => o.kind === 'device.create')).toMatchObject({ cancelled: true, state: 'sending' })
    expect(ops.find((o) => o.kind === 'device.delete')).toMatchObject({ clientUuid: created.clientUuid })
    expect(ops.find((o) => o.kind === 'device.update')).toBeUndefined()

    // the reply arrives anyway: the id is remembered (the delete needs it) but the list is not touched
    await h.outbox.saveServerList(5, [], 0)
    await h.outbox.completeCreate(created, serverRow(91, { client_uuid: created.clientUuid }))
    expect((await h.storage.get('eventDevices', 'tok1|5')).devices).toEqual([])
    expect(await h.outbox.resolveServerId(ops.find((o) => o.kind === 'device.delete'))).toBe(91)
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })

  it('a delete already waiting is not doubled', async () => {
    const h = harness()
    const a = await h.outbox.addDelete(5, 40)
    const b = await h.outbox.addDelete(5, 40)
    expect(b.id).toBe(a.id)
    expect(await all(h)).toHaveLength(1)
  })

  it("never touches another person's changes to the same item", async () => {
    const h = harness()
    await h.outbox.addUpdate(5, 40, laptop())
    h.state.user = 8
    await h.outbox.addDelete(5, 40)
    expect((await all(h)).map((o) => [o.userId, o.kind]).sort()).toEqual([
      [7, 'device.update'],
      [8, 'device.delete'],
    ])
  })
})

describe('photos', () => {
  it('stops at 5 photos counting saved images and waiting ones', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(40, { images: [{ id: 1, idxref: 1 }, { id: 2, idxref: 2 }, { id: 3, idxref: 3 }] })], 0)
    await h.outbox.addPhoto(5, 40, 'a')
    await h.outbox.addPhoto(5, 40, 'b')
    await expect(h.outbox.addPhoto(5, 40, 'c')).rejects.toBeInstanceOf(PhotoLimitError)
    expect(await all(h)).toHaveLength(2)

    await h.outbox.removePhoto(5, 40, { idxref: 1 })
    await h.outbox.addPhoto(5, 40, 'c') // a waiting removal frees a place
  })

  it('counts waiting photos of an item still waiting to be created', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      await h.outbox.addPhoto(5, created.localId, id)
    }
    await expect(h.outbox.addPhoto(5, created.localId, 'f')).rejects.toBeInstanceOf(PhotoLimitError)
  })

  it('removing a waiting photo deletes its op and stored copy; in flight it refuses', async () => {
    const h = harness()
    await h.storage.put('photos', { id: 'p1', size: 1 })
    await h.storage.put('photos', { id: 'p2', size: 1 })
    const one = await h.outbox.addPhoto(5, 40, 'p1')
    const two = await h.outbox.addPhoto(5, 40, 'p2')
    await h.outbox.markSending(two)

    await h.outbox.removePhoto(5, 40, { photoId: 'p1' })
    expect(await h.storage.get('photos', 'p1')).toBeUndefined()
    expect(await h.storage.get('outbox', one.id)).toBeUndefined()

    await expect(h.outbox.removePhoto(5, 40, { photoId: 'p2' })).rejects.toBeInstanceOf(BusyError)
    expect(await h.storage.get('photos', 'p2')).toBeDefined()
  })

  it('removing a saved image queues one removal, however often it is tapped', async () => {
    const h = harness()
    await h.outbox.removePhoto(5, 40, { idxref: 9 })
    await h.outbox.removePhoto(5, 40, { idxref: 9 })
    const ops = await all(h)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ kind: 'photo.remove', deviceId: 40, idxref: 9 })
  })
})

describe('retry and discard', () => {
  it('retry puts a failed op back in the queue', async () => {
    const h = harness()
    const op = await h.outbox.addUpdate(5, 40, laptop())
    await h.outbox.markFailed(op, 'server_error', 500)
    await h.outbox.retry(op.id)
    expect((await all(h))[0]).toMatchObject({ state: 'queued', refusals: 0, lastError: null })
  })

  it('discard removes the failed op, everything behind it and their photos', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.storage.put('photos', { id: 'p1', size: 1 })
    await h.outbox.addPhoto(5, created.localId, 'p1')
    const other = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markRefused(created, 'invalid', 422)

    expect(await h.outbox.discard(created.id)).toBe(true)
    expect((await all(h)).map((o) => o.id)).toEqual([other.id])
    expect(await h.storage.get('photos', 'p1')).toBeUndefined()
  })

  it('discarding a refused photo leaves the later edit of the same item alone', async () => {
    const h = harness()
    await h.storage.put('photos', { id: 'p1', size: 1 })
    const photo = await h.outbox.addPhoto(5, 40, 'p1')
    const edit = await h.outbox.addUpdate(5, 40, laptop({ brand: 'later' }))
    await h.outbox.markSending(photo)
    await h.outbox.markRefused(photo, 'photo_refused', 422)

    expect(await h.outbox.discard(photo.id)).toBe(true)
    expect((await all(h)).map((o) => o.id)).toEqual([edit.id])
    expect(await h.storage.get('photos', 'p1')).toBeUndefined()
  })

  it('discarding a create that may be on the server queues its removal by client_uuid', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markFailed(created, 'server_error', 500)

    await h.outbox.discard(created.id)
    const ops = await all(h)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ kind: 'device.delete', clientUuid: created.clientUuid, localId: created.localId })
  })

  it('only failed ops can be discarded', async () => {
    const h = harness()
    const op = await h.outbox.addUpdate(5, 40, laptop())
    expect(await h.outbox.discard(op.id)).toBe(false)
    expect(await all(h)).toHaveLength(1)
  })

  it('discardSilently removes a refused op that has nothing else queued, and nothing otherwise', async () => {
    const h = harness()
    const a = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(a)
    await h.outbox.markRefused(a, 'invalid', 422)
    expect(await h.outbox.discardSilently(a.id)).toBe(true)
    expect(await all(h)).toEqual([])

    const b = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(b)
    await h.outbox.addUpdate(5, b.localId, laptop({ brand: 'later' })) // behind the create
    await h.outbox.markRefused(b, 'invalid', 422)
    expect(await h.outbox.discardSilently(b.id)).toBe(false)
    expect(await all(h)).toHaveLength(2)
  })
})

describe('removing a photo that has just been sent', () => {
  async function sentPhoto(h) {
    await h.storage.put('photos', { id: 'p1', size: 1 })
    const op = await h.outbox.addPhoto(5, 40, 'p1')
    await h.outbox.markSending(op)
    await h.outbox.completePhotoAdd(op)

    return op
  }

  it('queues its removal from the site: the screen still showed it as waiting', async () => {
    const h = harness()
    const op = await sentPhoto(h)

    await h.outbox.removePhoto(5, 40, { photoId: 'p1' })

    expect(await all(h)).toMatchObject([{ kind: 'photo.remove', deviceId: 40, clientUuid: op.clientUuid }])
  })

  it('queues it once, however often it is asked for', async () => {
    const h = harness()
    await sentPhoto(h)

    await h.outbox.removePhoto(5, 40, { photoId: 'p1' })
    await h.outbox.removePhoto(5, 40, { photoId: 'p1' })

    expect(await all(h)).toHaveLength(1)
  })

  it('does nothing for the next person on the phone', async () => {
    const h = harness()
    await sentPhoto(h)
    h.state.user = 8

    expect(await h.outbox.removePhoto(5, 40, { photoId: 'p1' })).toBeNull()
    expect(await all(h)).toEqual([])
  })
})

describe('finishing a send', () => {
  const listOf = async (h) => (await h.storage.get('eventDevices', 'tok1|5')).devices

  it('completeCreate: remembers the id, adds the row once, bumps the generation', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(1)], 0)
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    const reply = serverRow(90, { client_uuid: created.clientUuid })
    await h.outbox.completeCreate(created, reply)

    expect((await listOf(h)).map((d) => d.id)).toEqual([1, 90])
    expect(await h.outbox.gen(5)).toBe(1)
    expect(await h.storage.kvGet('idmap:' + created.localId)).toBe(90)
    expect(await all(h)).toEqual([])

    // a reply seen twice does not add a second row
    await h.outbox.completeCreate(created, reply)
    expect((await listOf(h)).map((d) => d.id)).toEqual([1, 90])
  })

  it('a slow GET that started before a send cannot overwrite the newer list', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [], 0)
    const gen = await h.outbox.gen(5) // the GET starts here
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.completeCreate(created, serverRow(90, { client_uuid: created.clientUuid }))

    expect(await h.outbox.saveServerList(5, [], gen)).toBe(false)
    expect((await h.outbox.readList(5)).devices.map((d) => d.id)).toEqual([90])
    expect(await h.outbox.saveServerList(5, [serverRow(90)], await h.outbox.gen(5))).toBe(true)
  })

  it('a sent change is still shown even when no list was saved yet', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.completeCreate(created, serverRow(90, { client_uuid: created.clientUuid }))
    const gen = (await h.outbox.readList(5)).gen
    expect(gen).toBe(1)
    expect((await h.outbox.readList(5)).hasServerCopy).toBe(false)
    expect(await h.outbox.saveServerList(5, [], 0)).toBe(false)
  })

  it('completeUpdate replaces the row; a cancelled one only goes', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(40), serverRow(41)], 0)
    const upd = await h.outbox.addUpdate(5, 40, laptop({ brand: 'New' }))
    await h.outbox.markSending(upd)
    await h.outbox.completeUpdate(upd, serverRow(40, { brand: 'New' }))
    expect((await listOf(h))[0].brand).toBe('New')
    expect(await h.outbox.gen(5)).toBe(1)

    const second = await h.outbox.addUpdate(5, 41, laptop({ brand: 'Gone' }))
    await h.outbox.markSending(second)
    await h.outbox.addDelete(5, 41) // while in flight
    await h.outbox.completeUpdate(second, serverRow(41, { brand: 'Gone' }))
    expect((await listOf(h))[1].brand).toBe('Acme')
  })

  it('completeDelete removes the row by id or by client_uuid', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(40), serverRow(41, { client_uuid: 'cu' }), serverRow(42)], 0)
    const d1 = await h.outbox.addDelete(5, 40)
    await h.outbox.completeDelete(d1, 40)
    expect((await listOf(h)).map((d) => d.id)).toEqual([41, 42])

    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markQueued(created)
    // pretend the server has it under 41 / 'cu'
    const lookup = { ...(await h.outbox.addDelete(5, created.localId)) }
    expect(lookup.kind).toBe('device.delete')
    await h.outbox.completeDelete({ ...lookup, clientUuid: 'cu' }, null)
    expect((await listOf(h)).map((d) => d.id)).toEqual([42])
    expect(await h.outbox.gen(5)).toBe(2)
  })

  it('completePhotoAdd deletes the stored photo; completePhotoRemove drops the image from the row', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(40, { images: [{ id: 1, idxref: 7 }, { id: 2, idxref: 8 }] })], 0)
    await h.storage.put('photos', { id: 'p1', size: 1 })
    const add = await h.outbox.addPhoto(5, 40, 'p1')
    await h.outbox.completePhotoAdd(add)
    expect(await h.storage.get('photos', 'p1')).toBeUndefined()
    expect(await all(h)).toEqual([])

    const rem = await h.outbox.removePhoto(5, 40, { idxref: 7 })
    await h.outbox.completePhotoRemove(rem)
    expect((await listOf(h))[0].images.map((i) => i.idxref)).toEqual([8])
    expect(await all(h)).toEqual([])
  })
})

describe('marks', () => {
  it('markSending flags creates and photos as possibly on the server and counts attempts', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    const sent = await h.outbox.markSending(created)
    expect(sent).toMatchObject({ state: 'sending', attempts: 1, mayBeOnServer: true })

    const upd = await h.outbox.addUpdate(5, 40, laptop())
    expect(await h.outbox.markSending(upd)).toMatchObject({ mayBeOnServer: false })
  })

  it('markQueued counts 5xx and 408 refusals but not silence', async () => {
    const h = harness()
    const op = await h.outbox.addUpdate(5, 40, laptop())
    await h.outbox.markQueued(op)
    expect((await all(h))[0].refusals).toBe(0)
    await h.outbox.markQueued(op, { code: 'server_error', status: 503 })
    await h.outbox.markQueued(op, { code: null, status: 409 })
    const [stored] = await all(h)
    expect(stored.refusals).toBe(1)
    expect(stored.lastError).toMatchObject({ status: 409 })
  })

  it('markRefused says the server definitely did not keep it', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markRefused(created, 'event_gone', 404)
    expect((await all(h))[0]).toMatchObject({ state: 'failed', mayBeOnServer: false, lastError: { code: 'event_gone', status: 404 } })
  })

  it('a cancelled op that fails simply ends', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.addDelete(5, created.localId)
    await h.outbox.markFailed(created, 'server_error', 500)
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })

  it('marks on an op that has gone are ignored', async () => {
    const h = harness()
    const op = await h.outbox.addUpdate(5, 40, laptop())
    await h.outbox.addDelete(5, 40)
    expect(await h.outbox.markSending(op)).toBeNull()
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })

  it('resetSending puts every op in flight back in the queue', async () => {
    const h = harness()
    const a = await h.outbox.addUpdate(5, 40, laptop())
    const b = await h.outbox.addUpdate(5, 41, laptop())
    await h.outbox.markSending(a)
    await h.outbox.markFailed(b, 'invalid')
    await h.outbox.resetSending()
    expect((await all(h)).map((o) => o.state).sort()).toEqual(['failed', 'queued'])
  })

  it('resolveServerId uses the op, then the id map', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    const upd = await h.outbox.addUpdate(5, created.localId, laptop()) // merged: still the create
    expect(await h.outbox.resolveServerId(upd)).toBeNull()
    await h.outbox.markSending(created)
    const later = await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'z' }))
    await h.outbox.completeCreate(created, serverRow(90, { client_uuid: created.clientUuid }))
    expect(await h.outbox.resolveServerId(later)).toBe(90)
    expect(await h.outbox.resolveServerId({ deviceId: 12, localId: null })).toBe(12)
  })
})

describe('reading', () => {
  it('shows waiting creates even with no saved server list', async () => {
    const h = harness()
    await h.outbox.addCreate(5, laptop())
    const list = await h.outbox.readList(5)
    expect(list).toMatchObject({ hasServerCopy: false, savedAt: null, waiting: 1 })
    expect(list.devices).toHaveLength(1)
  })

  it('returns the saved rows with the waiting changes applied, and when they were saved', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(40)], 0)
    await h.outbox.addUpdate(5, 40, laptop({ brand: 'Edited' }))
    const list = await h.outbox.readList(5)
    expect(list.hasServerCopy).toBe(true)
    expect(list.savedAt).toBeGreaterThan(0)
    expect(list.devices[0]).toMatchObject({ id: 40, brand: 'Edited', sync: 'queued' })
    // the saved list itself is not edited
    expect((await h.storage.get('eventDevices', 'tok1|5')).devices[0].brand).toBe('Acme')
  })

  it("summary counts only the signed-in person's items and flags other people's", async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(40, { item_type: 'Kettle', brand: 'Bosch' })], 0)
    const mine = await h.outbox.addCreate(5, laptop())
    const edit = await h.outbox.addUpdate(5, 40, laptop({ item_type: '', brand: '' }))
    await h.outbox.markFailed(edit, 'invalid', 422)
    await h.outbox.markSending(mine)
    h.state.user = 8
    await h.outbox.addCreate(5, laptop())
    h.state.user = 7

    const s = await h.outbox.summary()
    expect(s).toMatchObject({ waiting: 1, sending: 1, failed: 1, waitingItems: 1, failedItems: 1, unsentItems: 2, otherUsers: true })
    expect(s.items).toHaveLength(2)
    expect(s.items.find((i) => i.opId === mine.id)).toMatchObject({ eventId: 5, kind: 'device.create', label: 'Laptop, Acme', state: 'sending' })
    expect(s.items.find((i) => i.opId === edit.id)).toMatchObject({ label: 'Kettle, Bosch', state: 'failed', code: 'invalid' })

    h.state.user = 9
    expect(await h.outbox.summary()).toMatchObject({ waiting: 0, failed: 0, waitingItems: 0, failedItems: 0, unsentItems: 0, otherUsers: true, items: [] })
  })

  it('counts items, not operations: an item and its photo are one item, an edit is the same item', async () => {
    const h = harness()
    await h.storage.put('photos', { id: 'p1', bytes: new ArrayBuffer(4), type: 'image/jpeg', size: 4 })
    await h.outbox.saveServerList(5, [serverRow(40)], 0)
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.addPhoto(5, created.localId, 'p1')
    await h.outbox.addUpdate(5, 40, laptop({ brand: 'Beta' }))
    await h.outbox.addPhoto(5, 40, 'p2')

    expect(await h.outbox.summary()).toMatchObject({ waiting: 4, waitingItems: 2, failed: 0, failedItems: 0, unsentItems: 2 })
  })

  it('an item with something that could not be sent counts once as not sent, whatever else of it waits', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    const photo = await h.outbox.addPhoto(5, created.localId, 'p1')
    await h.outbox.addPhoto(5, created.localId, 'p2')
    await h.outbox.markFailed(photo, 'invalid', 422)

    expect(await h.outbox.summary()).toMatchObject({ waiting: 2, failed: 1, waitingItems: 1, failedItems: 1, unsentItems: 1 })
  })
})

describe('an event id given as a string or a number is the same event', () => {
  const both = async (h) => {
    await h.outbox.addCreate(5, laptop())
    expect((await h.outbox.readList('5')).devices).toHaveLength(1)
    expect((await h.outbox.readList(5)).devices).toHaveLength(1)
    await h.outbox.saveServerList('5', [serverRow(40)], 0)
    expect((await h.outbox.readList(5)).hasServerCopy).toBe(true)
    expect(await h.outbox.gen(5)).toBe(await h.outbox.gen('5'))
    const op = await h.outbox.addUpdate('5', 40, laptop({ brand: 'Edited' }))
    expect(op.eventId).toBe(5)
    expect((await h.outbox.summary()).items.find((i) => i.opId === op.id).label).toBe('Laptop, Edited')
    expect(await h.outbox.ops({ eventId: '5' })).toHaveLength(2)
  }

  it('in memory', async () => {
    await both(harness())
  })

  it('on IndexedDB', async () => {
    const s = await openIdbStorage({ name: `outbox-eid-${Date.now()}-${Math.random()}` })
    try {
      await both(harness({ storage: s }))
    } finally {
      s.close()
    }
  })
})

describe('the summary keeps an item name for a delete', () => {
  it('a local item whose create may be on the server', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markQueued(created)
    await h.outbox.addDelete(5, created.localId)

    const { items } = await h.outbox.summary()
    expect(items.find((i) => i.kind === 'device.delete').label).toBe('Laptop, Acme')
  })

  it('a failed create that may be on the server is discarded', async () => {
    const h = harness()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markFailed(created, 'server_error', 500)
    await h.outbox.discard(created.id)

    const { items } = await h.outbox.summary()
    expect(items.find((i) => i.kind === 'device.delete').label).toBe('Laptop, Acme')
  })
})

describe('the same scenarios on IndexedDB', () => {
  const opened = []
  afterEach(() => opened.splice(0).forEach((s) => s.close()))

  const idb = async () => {
    const s = await openIdbStorage({ name: `outbox-${Date.now()}-${Math.random()}` })
    opened.push(s)

    return harness({ storage: s })
  }

  it('add, send fails with no answer, edit, delete', async () => {
    const h = await idb()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markQueued(created)
    await h.outbox.addUpdate(5, created.localId, laptop({ brand: 'B' }))
    expect((await h.outbox.readList(5)).devices).toHaveLength(1)
    await h.outbox.addDelete(5, created.localId)
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
    expect((await h.outbox.readList(5)).devices).toEqual([])
  })

  it('50 creates at once, then reply and finish with photos', async () => {
    const h = await idb()
    const made = await Promise.all(Array.from({ length: 50 }, () => h.outbox.addCreate(5, laptop())))
    expect(new Set(made.map((o) => o.seq)).size).toBe(50)
    expect(new Set(made.map((o) => o.localId)).size).toBe(50)

    await h.storage.put('photos', { id: 'p1', size: 1 })
    await h.outbox.saveServerList(5, [], 0)
    const op = made[0]
    await h.outbox.markSending(op)
    await h.outbox.completeCreate(op, serverRow(90, { client_uuid: op.clientUuid }))
    const photo = await h.outbox.addPhoto(5, op.localId, 'p1')
    expect(photo.deviceId).toBe(90)
    await h.outbox.completePhotoAdd(photo)
    expect(await h.storage.get('photos', 'p1')).toBeUndefined()
    expect((await h.outbox.readList(5)).devices.find((d) => d.id === 90)).toBeTruthy()
    expect(await all(h)).toHaveLength(49)
  })

  it('discard of a possibly-sent create queues the lookup-delete', async () => {
    const h = await idb()
    const created = await h.outbox.addCreate(5, laptop())
    await h.outbox.markSending(created)
    await h.outbox.markFailed(created, 'server_error', 500)
    await h.outbox.discard(created.id)
    expect((await all(h)).map((o) => o.kind)).toEqual(['device.delete'])
  })
})

describe('the summary names the event from the saved lists', () => {
  it('takes eventName from the eventtitle of a saved row of that event', async () => {
    const h = harness()
    await h.outbox.saveServerList(5, [serverRow(100, { eventtitle: 'Hall repair cafe' })])
    await h.outbox.addCreate(5, laptop())
    await h.outbox.addCreate(6, laptop())

    const { items } = await h.outbox.summary()
    expect(items.find((i) => i.eventId === 5).eventName).toBe('Hall repair cafe')
    expect(items.find((i) => i.eventId === 6)).not.toHaveProperty('eventName')
  })
})
