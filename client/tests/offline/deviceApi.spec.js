import { describe, expect, it, vi } from 'vitest'
import { createOfflineDeviceApi } from '../../app/offline/deviceApi.js'
import { PhotoNotKeptError, listPhotoAttempts } from '../../app/offline/photos.js'
import { serverRow } from './outboxHarness.js'
import { PAYLOAD, apiError, deferred, noResponse, setup } from './syncHarness.js'

// The wrapper over the real waiting list and the real sender, with the
// requests faked.
function build({ online = true, waitMs = 40 } = {}) {
  const s = setup()
  const connectivity = { online }
  const noted = { served: [], notSaved: [], changed: [] }
  const rawDevice = {
    del: vi.fn(async (id) => ({ id: String(id), stats: { direct: true } })),
    options: vi.fn(async () => ({ data: { spare_parts: [] } })),
    itemTypes: vi.fn(async () => ({ data: [] })),
    categories: vi.fn(),
    categoryClusters: vi.fn(),
    brands: vi.fn(),
    search: vi.fn(),
    latestRepairedEvent: vi.fn(),
    uploadImage: vi.fn(),
    deleteImage: vi.fn(),
  }
  const rawEvent = { devices: vi.fn(async () => ({ data: [serverRow(100)] })) }
  let kept = 0
  const photos = {
    add: vi.fn(async () => {
      const id = `kept-${++kept}`
      s.photos.put(id)

      return { id, size: 100 }
    }),
    remove: vi.fn(async () => {}),
  }
  const wrapper = createOfflineDeviceApi({
    rawDevice,
    rawEvent,
    outbox: s.outbox,
    sync: s.engine,
    photos,
    storage: s.storage,
    connectivity,
    owner: () => s.state.owner,
    noteServedFromCache: (...a) => noted.served.push(a),
    noteNotSaved: (...a) => noted.notSaved.push(a),
    changed: (info) => noted.changed.push(info),
    waitMs,
  })

  return { ...s, wrapper, rawDevice, rawEvent, photos, connectivity, noted }
}

const withEvent = { ...PAYLOAD, eventid: 5 }

describe('create', () => {
  it('returns the server reply when it is sent in time', async () => {
    const s = build()
    const reply = await s.wrapper.create(withEvent)

    expect(reply.id).toBe(101)
    expect(reply.device.id).toBe(101)
    expect(reply.queued).toBeUndefined()
    expect(s.api.callsOf('createDevice')[0].args[0]).toMatchObject({ eventid: 5, item_type: 'Laptop' })
    expect(await s.ops()).toEqual([])
  })

  it('throws the refusal and removes the waiting copy when the server says no within the wait', async () => {
    const s = build()
    s.api.script('createDevice', apiError(422, { message: 'Nope' }))

    await expect(s.wrapper.create(withEvent)).rejects.toMatchObject({ status: 422 })
    expect(await s.ops()).toEqual([])
  })

  it('still throws, and drops only the refused edit, when another change to the item is waiting', async () => {
    const s = build({ waitMs: 5000 })
    const gate = deferred()
    s.api.script('updateDevice', () => gate.promise)

    const pending = s.wrapper.update(100, { ...withEvent, brand: 'Beta' })
    await vi.waitFor(() => expect(s.api.count('updateDevice')).toBe(1))
    await s.outbox.removePhoto(5, 100, { idxref: 3 })
    gate.reject(apiError(422))

    await expect(pending).rejects.toMatchObject({ status: 422 })
    await vi.waitFor(() => expect(s.api.count('deleteImage')).toBe(1))
    expect((await s.ops()).map((o) => o.kind)).not.toContain('device.update')
  })

  it('answers "kept on the phone" when nothing came back in time', async () => {
    const s = build()
    const gate = deferred()
    s.api.script('createDevice', () => gate.promise)

    const reply = await s.wrapper.create(withEvent)

    expect(reply).toMatchObject({ queued: true, stats: null })
    expect(reply.id).toBeLessThan(0)
    expect(reply.device).toMatchObject({ id: reply.id, item_type: 'Laptop', category: { id: 11, name: 'Laptop' } })
    expect(reply.device.sync).toBeTruthy()
    expect(reply.device.key).toBeTruthy()
    expect(s.noted.changed.at(-1)).toEqual({ queued: true })
    gate.resolve({ id: 150, device: serverRow(150), stats: {} })
  })

  it('answers "kept on the phone" at once when there is no signal', async () => {
    const s = build()
    s.api.script('createDevice', noResponse())

    const reply = await s.wrapper.create(withEvent)

    expect(reply.queued).toBe(true)
    expect(await s.ops()).toHaveLength(1)
  })
})

describe('update', () => {
  it('returns the server reply when it is sent in time', async () => {
    const s = build()
    const reply = await s.wrapper.update(100, { ...withEvent, brand: 'Beta' })

    expect(reply.device.brand).toBe('Beta')
    expect(s.api.callsOf('updateDevice')[0].args).toEqual([100, expect.objectContaining({ eventid: 5, brand: 'Beta' })])
  })

  it('answers "kept on the phone" with the edited row when there is no signal', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])
    s.api.script('updateDevice', noResponse())

    const reply = await s.wrapper.update(100, { ...withEvent, brand: 'Beta' })

    expect(reply).toMatchObject({ queued: true, stats: null, device: { id: 100, brand: 'Beta' } })
  })

  it('edits an item made on the phone: the edit follows the create once it is on the server', async () => {
    const s = build()
    s.api.script('createDevice', noResponse(), noResponse())
    const made = await s.wrapper.create(withEvent)

    const reply = await s.wrapper.update(made.id, { ...withEvent, brand: 'Beta' })
    expect(reply.queued).toBe(true)
    expect(reply.device).toMatchObject({ id: made.id, brand: 'Beta' })

    await s.engine.flush()
    expect(await s.ops()).toEqual([])
    expect(s.api.count('createDevice')).toBe(3)
    expect(s.api.callsOf('updateDevice')[0].args[1]).toMatchObject({ brand: 'Beta' })
  })
})

describe('editing an item already marked not sent', () => {
  it('sends the corrected item instead of throwing the old refusal', async () => {
    const s = build({ waitMs: 20 })
    const gate = deferred()
    s.api.script('createDevice', () => gate.promise)
    const made = await s.wrapper.create(withEvent)
    gate.reject(apiError(422, { message: 'Nope' }))
    await vi.waitFor(async () => expect((await s.ops()).map((o) => o.state)).toEqual(['failed']))

    const reply = await s.wrapper.update(made.id, { ...withEvent, brand: 'ZZ-fixed' })

    expect(reply.queued).toBe(true)
    await vi.waitFor(() => expect(s.api.count('createDevice')).toBe(2))
    expect(s.api.callsOf('createDevice')[1].args[0]).toMatchObject({ brand: 'ZZ-fixed' })
    expect(await s.ops()).toEqual([])
  })
})

describe('a correction the server refuses', () => {
  // The item was kept for later and the edit rewrites it in place; a refusal
  // of the edit must not take the earlier, valid item with it.
  async function keptItem(s) {
    s.flags.can = false
    const made = await s.wrapper.create(withEvent)
    s.flags.can = true
    s.api.script('createDevice', apiError(422, { message: 'Nope' }))

    return made
  }

  it('leaves the earlier waiting item on the list with its original values', async () => {
    const s = build()
    const made = await keptItem(s)

    await expect(s.wrapper.update(made.id, { ...withEvent, age: 99999 })).rejects.toMatchObject({ status: 422 })

    const ops = await s.ops()
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ kind: 'device.create', state: 'queued', payload: expect.objectContaining({ item_type: 'Laptop' }) })
    expect(ops[0].payload.age).not.toBe(99999)
    const { devices } = await s.outbox.readList(5)
    expect(devices.map((d) => d.id)).toEqual([made.id])
  })

  it('lets the form save again: the item is still the waiting one, not a PATCH on a missing id', async () => {
    const s = build()
    const made = await keptItem(s)
    await expect(s.wrapper.update(made.id, { ...withEvent, age: 99999 })).rejects.toMatchObject({ status: 422 })
    s.flags.can = false

    const again = await s.wrapper.update(made.id, { ...withEvent, brand: 'Beta' })

    expect(again).toMatchObject({ queued: true, device: { id: made.id, brand: 'Beta' } })
    expect((await s.ops()).map((o) => [o.kind, o.payload.brand])).toEqual([['device.create', 'Beta']])
  })

  it('leaves the earlier waiting edit of a saved item in place', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])
    s.flags.can = false
    await s.wrapper.update(100, { ...withEvent, brand: 'Beta' })
    s.flags.can = true
    s.api.script('updateDevice', apiError(422, { message: 'Nope' }))

    await expect(s.wrapper.update(100, { ...withEvent, brand: 'Refused' })).rejects.toMatchObject({ status: 422 })

    const ops = await s.ops()
    expect(ops).toHaveLength(1)
    expect(ops[0].payload.brand).toBe('Beta')
    expect((await s.outbox.readList(5)).devices[0]).toMatchObject({ brand: 'Beta' })
  })

  it('keeps the item when photos wait behind it, with the original values', async () => {
    const s = build()
    const made = await keptItem(s)
    await s.wrapper.addPhoto(5, made.id, { name: 'a.jpg' })

    await expect(s.wrapper.update(made.id, { ...withEvent, age: 99999 })).rejects.toMatchObject({ status: 422 })

    const create = (await s.ops()).find((o) => o.kind === 'device.create')
    expect(create).toMatchObject({ state: 'queued' })
    expect(create.payload.age).not.toBe(99999)
  })
})

describe('del', () => {
  it('finds the event from the saved list and returns the server reply', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])

    const reply = await s.wrapper.del(100)

    expect(reply).toMatchObject({ id: 100, stats: {} })
    expect(s.api.callsOf('deleteDevice')[0].args).toEqual([100])
    expect(s.rawDevice.del).not.toHaveBeenCalled()
  })

  it('finds the event from the waiting changes for an item made on the phone', async () => {
    const s = build()
    s.api.script('createDevice', noResponse())
    const made = await s.wrapper.create(withEvent)

    const reply = await s.wrapper.del(made.id)

    // It never left the phone, so nothing is sent.
    expect(reply).toEqual({ id: made.id, stats: null })
    expect(await s.ops()).toEqual([])
  })

  it('is kept for later with no signal', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])
    s.api.script('deleteDevice', noResponse())

    expect(await s.wrapper.del(100)).toEqual({ id: 100, stats: null, queued: true })
  })

  it('goes to the server directly when the event cannot be found', async () => {
    const s = build()

    const reply = await s.wrapper.del(999)

    expect(s.rawDevice.del).toHaveBeenCalledWith(999)
    expect(reply.stats).toEqual({ direct: true })
    expect(await s.ops()).toEqual([])
  })
})

describe('photos', () => {
  it('keeps the photo, queues it and kicks the sender', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])

    const result = await s.wrapper.addPhoto(5, 100, { name: 'a.jpg' })

    expect(result).toMatchObject({ queued: true, photoId: 'kept-1' })
    await vi.waitFor(() => expect(s.api.count('attachImage')).toBe(1))
  })

  it('a photo for no item is refused, and nothing is kept for it', async () => {
    const s = build()

    for (const missing of [undefined, null, '', Number.NaN]) {
      await expect(s.wrapper.addPhoto(5, missing, { name: 'a.jpg' })).rejects.toThrow(TypeError)
    }

    expect(s.photos.add).not.toHaveBeenCalled()
    expect(await s.outbox.ops({ mine: true })).toEqual([])
  })

  it('records a photo that could not be kept and says so', async () => {
    const s = build()
    s.photos.add.mockRejectedValueOnce(new PhotoNotKeptError('space'))
    await s.outbox.saveServerList(5, [serverRow(100)])

    await expect(s.wrapper.addPhoto(5, 100, { name: 'big.jpg' })).rejects.toBeInstanceOf(PhotoNotKeptError)

    expect(await listPhotoAttempts(s.storage)).toEqual([
      expect.objectContaining({ eventId: 5, name: 'big.jpg', reason: 'space', deviceLabel: 'Laptop, Acme' }),
    ])
    expect(await s.ops()).toEqual([])
  })

  it('lets go of the stored photo when the item cannot take another', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100, { images: [1, 2, 3, 4, 5].map((i) => ({ idxref: i, path: `${i}.jpg` })) })])

    await expect(s.wrapper.addPhoto(5, 100, { name: 'a.jpg' })).rejects.toThrow()
    expect(s.photos.remove).toHaveBeenCalledWith('kept-1')
  })

  it('removes a photo that never left the phone without sending anything', async () => {
    const s = build()
    s.connectivity.online = false
    await s.outbox.saveServerList(5, [serverRow(100)])
    await s.wrapper.addPhoto(5, 100, { name: 'a.jpg' })

    expect(await s.wrapper.removePhoto(5, 100, { photoId: 'kept-1' })).toEqual({ queued: false })
    expect(await s.ops()).toEqual([])
    expect(s.api.calls).toEqual([])
  })

  it('removes a photo that was sent while the screen still showed it as waiting', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])
    await s.wrapper.addPhoto(5, 100, { name: 'a.jpg' })
    await s.engine.flush()
    const [, , clientUuid] = s.api.callsOf('attachImage')[0].args
    s.api.script('listDevices', { data: [serverRow(100, { images: [{ idxref: 9, path: 'a.jpg', client_uuid: clientUuid }] })] })

    expect(await s.wrapper.removePhoto(5, 100, { photoId: 'kept-1' })).toEqual({ queued: false })
    expect(s.api.callsOf('deleteImage')[0].args).toEqual([100, 9])
    expect(await s.ops()).toEqual([])
  })

  it('removes a photo on the server and waits for the answer', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100, { images: [{ idxref: 3, path: 'a.jpg' }] })])

    expect(await s.wrapper.removePhoto(5, 100, { idxref: 3 })).toEqual({ queued: false })
    expect(s.api.callsOf('deleteImage')[0].args).toEqual([100, 3])
  })
})

describe('devices(eventId)', () => {
  it('saves what the server says and returns it with the waiting changes laid over', async () => {
    const s = build()
    s.rawEvent.devices.mockResolvedValueOnce({ data: [serverRow(100), serverRow(101)] })

    const read = await s.wrapper.devices(5)

    expect(read.data.map((d) => d.id)).toEqual([100, 101])
    expect(read.saved.fromCache).toBe(false)
    expect((await s.outbox.readList(5)).hasServerCopy).toBe(true)
    expect(s.noted.served).toEqual([])
  })

  it('shows the saved list when nothing answers, and says so', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])
    s.rawEvent.devices.mockRejectedValueOnce(noResponse())

    const read = await s.wrapper.devices(5)

    expect(read.data.map((d) => d.id)).toEqual([100])
    expect(read.saved.fromCache).toBe(true)
    expect(read.saved.savedAt).toBeGreaterThan(0)
    expect(s.noted.served).toEqual([['/api/v2/events/5/devices', read.saved.savedAt]])
  })

  it('does not even ask when it is known to be offline and a copy is saved', async () => {
    const s = build({ online: false })
    await s.outbox.saveServerList(5, [serverRow(100)])

    const read = await s.wrapper.devices(5)

    expect(s.rawEvent.devices).not.toHaveBeenCalled()
    expect(read.saved.fromCache).toBe(true)
  })

  it('throws the offline error, and notes the page, when nothing answers and nothing is saved', async () => {
    const s = build()
    s.rawEvent.devices.mockRejectedValueOnce(noResponse())

    await expect(s.wrapper.devices(5)).rejects.toMatchObject({ name: 'APIError', offline: true })
    expect(s.noted.notSaved).toEqual([['/api/v2/events/5/devices']])
  })

  it('treats an answer that is not a list as no answer', async () => {
    const s = build()
    s.rawEvent.devices.mockResolvedValueOnce('<html>sign in to the wifi</html>')

    await expect(s.wrapper.devices(5)).rejects.toMatchObject({ offline: true })
    expect((await s.outbox.readList(5)).hasServerCopy).toBe(false)
  })

  it('never hides an HTTP error behind the saved list', async () => {
    const s = build()
    await s.outbox.saveServerList(5, [serverRow(100)])
    const error = apiError(500)
    s.rawEvent.devices.mockRejectedValueOnce(error)

    await expect(s.wrapper.devices(5)).rejects.toBe(error)
    expect(s.noted.served).toEqual([])
  })

  it('asks again when a send finished while the request was out, so an old answer does not win', async () => {
    const s = build()
    const withImage = serverRow(100, { images: [{ idxref: 3, path: 'a.jpg' }] })
    await s.outbox.saveServerList(5, [withImage])
    s.api.script('deleteImage', noResponse())
    const op = await s.outbox.removePhoto(5, 100, { idxref: 3 })

    s.rawEvent.devices
      .mockImplementationOnce(async () => {
        // The send completes during the request: the answer below is older.
        await s.outbox.completePhotoRemove(op)

        return { data: [withImage] }
      })
      .mockResolvedValueOnce({ data: [serverRow(100)] })

    const read = await s.wrapper.devices(5)

    expect(s.rawEvent.devices).toHaveBeenCalledTimes(2)
    expect(read.data[0].images).toEqual([])
  })
})

describe('pass-throughs', () => {
  it('hands every other DeviceAPI method straight on', async () => {
    const s = build()

    await s.wrapper.options('x')
    await s.wrapper.itemTypes()

    expect(s.rawDevice.options).toHaveBeenCalledWith('x')
    expect(s.rawDevice.itemTypes).toHaveBeenCalled()
    for (const name of ['categories', 'categoryClusters', 'brands', 'search', 'latestRepairedEvent', 'uploadImage', 'deleteImage']) {
      expect(typeof s.wrapper[name]).toBe('function')
    }
  })
})

describe('a list is saved only for the person who asked for it', () => {
  it('a list answered after someone else signed in is not saved under them', async () => {
    const s = build()
    const gate = deferred()
    s.rawEvent.devices.mockImplementationOnce(() => gate.promise)
    const read = s.wrapper.devices(5)
    await vi.waitFor(() => expect(s.rawEvent.devices).toHaveBeenCalled())

    s.state.owner = 'tok2'
    gate.resolve({ data: [serverRow(100)] })
    await read.catch(() => {})

    expect(await s.storage.all('eventDevices')).toEqual([])
  })
})
