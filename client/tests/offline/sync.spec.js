import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSyncEngine } from '../../app/offline/sync.js'
import { serverRow } from './outboxHarness.js'
import { METHOD, PAYLOAD, apiError, deferred, noResponse, seed, setup } from './syncHarness.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const KINDS = ['device.create', 'device.update', 'device.delete', 'photo.add', 'photo.remove']
const find = async (s, id) => (await s.ops()).find((o) => o.id === id)
const B = { ...PAYLOAD, brand: 'Other' }

// The op under test is first in the list; a create for another item follows it.
async function twoItems(kind) {
  const s = setup()
  const op = await seed(s, kind)
  const other = await s.outbox.addCreate(5, B)

  return { s, op, other }
}

// The create for the other item is the only createDevice call unless the op under test is a create.
const otherSent = (s, kind) => s.api.count('createDevice') === (kind === 'device.create' ? 2 : 1)

describe('the outcome table, for every kind of change', () => {
  describe.each(KINDS)('%s', (kind) => {
    it('no answer: stays queued, counts for nothing, stops the flush and tells connectivity', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], noResponse())
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 0, lastError: null })
      expect(s.connectivity.reportNoResponse).toHaveBeenCalledTimes(1)
      expect(s.api.count('createDevice')).toBe(kind === 'device.create' ? 1 : 0)
    })

    it('a 200 with the wrong body (a web page) is treated as no answer', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], '<html>Sign in to the wifi</html>')
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 0, lastError: null })
      expect(s.connectivity.reportNoResponse).toHaveBeenCalledTimes(1)
      expect(s.api.count('createDevice')).toBe(kind === 'device.create' ? 1 : 0)
    })

    it('401: stays queued, stops, asks for sign in', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(401))
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued' })
      expect(s.problems).toEqual([{ needsSignIn: true }])
      expect(s.api.count('createDevice')).toBe(kind === 'device.create' ? 1 : 0)
    })

    it('403 consent_required: stays queued, stops, asks for consent', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(403, { reason: 'consent_required' }))
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued' })
      expect(s.problems).toEqual([{ needsConsent: true }])
      expect(s.api.count('createDevice')).toBe(kind === 'device.create' ? 1 : 0)
    })

    it('403 otherwise: refused no_permission, the others carry on', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(403, { message: 'no' }))
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'failed', mayBeOnServer: false })
      expect((await find(s, op.id)).lastError).toMatchObject({ code: 'no_permission', status: 403 })
      expect(otherSent(s, kind)).toBe(true)
    })

    it('404', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(404))
      await s.engine.flush()

      if (kind === 'device.delete' || kind === 'photo.remove') {
        expect(await find(s, op.id)).toBeUndefined()
      } else {
        const expected = kind === 'device.create' ? 'event_gone' : 'item_gone'
        expect((await find(s, op.id)).lastError.code).toBe(expected)
        expect(await find(s, op.id)).toMatchObject({ state: 'failed' })
      }
      expect(otherSent(s, kind)).toBe(true)
    })

    it.each([409, 425])('%i: stays queued, the lane backs off, the others carry on', async (status) => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(status))
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 0 })
      expect((await find(s, op.id)).lastError.status).toBe(status)
      expect(otherSent(s, kind)).toBe(true)

      await s.engine.flush()
      expect(s.api.count(METHOD[kind])).toBe(kind === 'device.create' ? 2 : 1)
      s.clock.t += 5000
      await s.engine.flush()
      expect(s.api.count(METHOD[kind])).toBe(kind === 'device.create' ? 3 : 2)
      expect(await find(s, op.id)).toBeUndefined()
    })

    if (kind !== 'photo.add') {
      it('422: refused invalid, the others carry on', async () => {
        const { s, op } = await twoItems(kind)
        s.api.script(METHOD[kind], apiError(422, { errors: {} }))
        await s.engine.flush()

        expect(await find(s, op.id)).toMatchObject({ state: 'failed', mayBeOnServer: false })
        expect((await find(s, op.id)).lastError).toMatchObject({ code: 'invalid', status: 422 })
        expect(otherSent(s, kind)).toBe(true)
      })
    }

    it('429: stays queued, the flush stops and nothing is sent for 60 seconds', async () => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(429))
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 0 })
      expect(s.api.count('createDevice')).toBe(kind === 'device.create' ? 1 : 0)

      s.clock.t += 59000
      await s.engine.flush()
      expect(s.api.count(METHOD[kind])).toBe(1)

      s.clock.t += 1000
      await s.engine.flush()
      expect(await find(s, op.id)).toBeUndefined()
    })

    it.each([408, 500, 503])('%i: stays queued, counts a refusal, the lane backs off', async (status) => {
      const { s, op } = await twoItems(kind)
      s.api.script(METHOD[kind], apiError(status))
      await s.engine.flush()

      expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 1 })
      expect((await find(s, op.id)).lastError.status).toBe(status)
      expect(otherSent(s, kind)).toBe(true)
    })

    it('success: the op leaves the list', async () => {
      const { s, op } = await twoItems(kind)
      await s.engine.flush()

      expect(await find(s, op.id)).toBeUndefined()
      expect(s.api.count(METHOD[kind])).toBe(kind === 'device.create' ? 2 : 1)
    })
  })
})

describe('bodies and the first send', () => {
  it('create sends the form, the event and the client uuid; the saved list gets the new item', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.flush()

    expect(s.api.callsOf('createDevice')[0].args[0]).toEqual({ ...PAYLOAD, eventid: 5, client_uuid: op.clientUuid })
    expect(await s.ops()).toEqual([])
    const list = await s.outbox.readList(5)
    expect(list.devices.map((d) => d.id)).toEqual([100, 101])
    expect(s.changes).toEqual([{ events: [5], completed: 1, allSent: true }])
  })

  it('update sends the form and the event to the server id', async () => {
    const s = setup()
    await s.outbox.addUpdate(5, 100, { ...PAYLOAD, brand: 'Beta' })
    await s.engine.flush()

    expect(s.api.callsOf('updateDevice')[0].args).toEqual([100, { ...PAYLOAD, brand: 'Beta', eventid: 5 }])
  })

  it('an edit is sent for good when the site answers with the id as a string', async () => {
    const s = setup()
    s.api.script('updateDevice', (id) => ({ id: String(id), device: serverRow(id), stats: {} }))
    await s.outbox.addUpdate(5, 100, { ...PAYLOAD, brand: 'Beta' })
    await s.engine.flush()

    expect(await s.ops()).toEqual([])
  })

  it('a photo removal made by client id finds the photo on the item and deletes it', async () => {
    const s = setup()
    s.photos.put('p1')
    const add = await s.outbox.addPhoto(5, 100, 'p1')
    await s.outbox.markSending(add)
    await s.outbox.markQueued(add)
    await s.outbox.removePhoto(5, 100, { photoId: 'p1' })
    s.api.script('listDevices', () => ({
      data: [serverRow(100, { images: [{ idxref: 7, client_uuid: add.clientUuid }] })],
    }))
    await s.engine.flush()

    expect(s.api.callsOf('deleteImage')[0].args).toEqual([100, 7])
    expect(await s.ops()).toEqual([])
  })

  it('a photo is uploaded then attached with its own client uuid', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    await s.engine.flush()

    expect(s.photos.uploads).toHaveLength(1)
    expect(s.api.callsOf('attachImage')[0].args).toEqual([100, 'key-1', op.clientUuid])
    expect(await s.ops()).toEqual([])
  })

  it('a photo removal sends the image reference', async () => {
    const s = setup()
    await seed(s, 'photo.remove')
    await s.engine.flush()

    expect(s.api.callsOf('deleteImage')[0].args).toEqual([100, 3])
  })

  it('the engine uses the copy markSending returns', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, op.localId, { ...PAYLOAD, brand: 'Edited' })
    await s.engine.flush()

    expect(s.api.callsOf('createDevice')[0].args[0].brand).toBe('Edited')
  })
})

describe('order, lanes and one at a time', () => {
  it('sends one request at a time in the order the changes were made', async () => {
    const s = setup()
    const first = deferred()
    s.api.script('createDevice', () => first.promise)
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, 100, { ...PAYLOAD, brand: 'Beta' })
    await s.outbox.removePhoto(5, 100, { idxref: 3 })

    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.api.names()).toEqual(['createDevice'])

    first.resolve({ id: 101, device: serverRow(101), stats: {} })
    await done
    expect(s.api.names().slice(0, 3)).toEqual(['createDevice', 'updateDevice', 'deleteImage'])
  })

  it('changes added while it runs are sent in the same flush', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', async () => {
      await s.outbox.addUpdate(5, 100, { ...PAYLOAD, brand: 'Late' })

      return { id: 101, device: serverRow(101), stats: {} }
    })
    await s.engine.flush()

    expect(s.api.count('updateDevice')).toBe(1)
    expect(await s.ops()).toEqual([])
  })

  it('a refused create does not stop another item, and its own later photo waits', async () => {
    const s = setup()
    const a = await s.outbox.addCreate(5, PAYLOAD)
    s.photos.put('p1')
    await s.outbox.addPhoto(5, a.localId, 'p1')
    await s.outbox.addCreate(5, B)
    s.api.script('createDevice', apiError(422))
    await s.engine.flush()

    expect(s.api.count('createDevice')).toBe(2)
    expect(s.api.count('attachImage')).toBe(0)
    const left = await s.ops()
    expect(left.map((o) => [o.kind, o.state])).toEqual([
      ['device.create', 'failed'],
      ['photo.add', 'queued'],
    ])
  })

  it('a backing-off item does not block the others and its own later changes wait', async () => {
    const s = setup()
    await s.outbox.addUpdate(5, 100, { ...PAYLOAD, brand: 'One' })
    await s.outbox.addPhoto(5, 100, 'p1')
    s.photos.put('p1')
    await s.outbox.addCreate(5, B)
    s.api.script('updateDevice', apiError(500))
    await s.engine.flush()

    expect(s.api.count('attachImage')).toBe(0)
    expect(s.api.count('createDevice')).toBe(1)
  })

  it('a flush runs again once when kicked while running', async () => {
    const s = setup()
    const d = deferred()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', () => d.promise.then(() => noResponse()))
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)
    s.engine.kick()
    s.engine.kick()
    d.resolve()
    await done

    expect(s.api.count('createDevice')).toBe(2)
  })

  it('flush() returns the same promise while one is running', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    expect(s.engine.flush()).toBe(s.engine.flush())
  })

  it('is wrapped in the sync lock when locks are given', async () => {
    const s = setup({ withLocks: true })
    await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.flush()

    expect(s.lockCalls).toEqual(['restarters-sync'])
    expect(s.api.count('createDevice')).toBe(1)
  })
})

describe('start', () => {
  it('puts items that were in flight back and sends them, resetting once', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.markSending(op)
    const reset = vi.spyOn(s.outbox, 'resetSending')

    await s.engine.start()
    await s.engine.start()

    expect(reset).toHaveBeenCalledTimes(1)
    expect(s.api.count('createDevice')).toBe(1)
    expect(await s.ops()).toEqual([])
  })
})

describe('a reply that never arrived', () => {
  it('sends the same client uuid again and the server does not duplicate', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', (body) => {
      s.api.defaults.createDevice(body)

      return noResponse()
    })
    await s.engine.flush()

    expect(await find(s, op.id)).toMatchObject({ state: 'queued', mayBeOnServer: true })
    expect(s.api.server.devices).toHaveLength(2)

    await s.engine.flush()
    const [first, second] = s.api.callsOf('createDevice')
    expect(second.args[0].client_uuid).toBe(first.args[0].client_uuid)
    expect(s.api.server.devices).toHaveLength(2)
    expect(await s.ops()).toEqual([])
  })

  it('deleting that item looks it up by client uuid and deletes it', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', (body) => {
      s.api.defaults.createDevice(body)

      return noResponse()
    })
    await s.engine.flush()
    await s.outbox.addDelete(5, op.localId)
    await s.engine.flush()

    expect(s.api.count('listDevices')).toBeGreaterThanOrEqual(1)
    expect(s.api.callsOf('deleteDevice')[0].args[0]).toBe(101)
    expect(s.api.server.devices.map((d) => d.id)).toEqual([100])
    expect(await s.ops()).toEqual([])
  })

  it('deleting an item the server never saw sends no delete', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', noResponse())
    await s.engine.flush()
    await s.outbox.addDelete(5, op.localId)
    await s.engine.flush()

    expect(s.api.count('listDevices')).toBeGreaterThanOrEqual(1)
    expect(s.api.count('deleteDevice')).toBe(0)
    expect(await s.ops()).toEqual([])
  })
})

describe('changes to an item that is only on this phone', () => {
  it('an update waits for its create, then goes to the server id the create got', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', apiError(500))
    await s.engine.flush()
    await s.outbox.addUpdate(5, op.localId, { ...PAYLOAD, brand: 'Edited' })
    await s.engine.flush()
    expect(s.api.count('updateDevice')).toBe(0)

    s.clock.t += 5000
    await s.engine.flush()
    const [id, body] = s.api.callsOf('updateDevice')[0].args
    expect(id).toBe(101)
    expect(body).toMatchObject({ brand: 'Edited', eventid: 5 })
    expect(await s.ops()).toEqual([])
  })

  it('a photo waits for its create too', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.photos.put('p1')
    s.api.script('createDevice', apiError(500))
    await s.engine.flush()
    await s.outbox.addPhoto(5, op.localId, 'p1')
    await s.engine.flush()
    expect(s.photos.upload).not.toHaveBeenCalled()

    s.clock.t += 5000
    await s.engine.flush()
    expect(s.api.callsOf('attachImage')[0].args[0]).toBe(101)
  })

  it.each([
    ['device.update', 'updateDevice'],
    ['photo.add', 'attachImage'],
  ])('a %s with no create left and no server id can never be sent: refused item_gone', async (kind, method) => {
    const s = setup()
    const op =
      kind === 'photo.add'
        ? (s.photos.put('p1'), await s.outbox.addPhoto(5, -9, 'p1'))
        : await s.outbox.addUpdate(5, -9, PAYLOAD)
    await s.engine.flush()

    expect(s.api.count(method)).toBe(0)
    expect(await find(s, op.id)).toMatchObject({ state: 'failed' })
    expect((await find(s, op.id)).lastError.code).toBe('item_gone')
  })

  it('deleted while its create is in flight: the create finishes, then the item is deleted', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    const inFlight = deferred()
    s.api.script('createDevice', () => inFlight.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)

    await s.outbox.addDelete(5, op.localId)
    expect((await find(s, op.id)).cancelled).toBe(true)
    s.api.server.devices.push(serverRow(101, { client_uuid: op.clientUuid }))
    inFlight.resolve({ id: 101, device: serverRow(101, { client_uuid: op.clientUuid }), stats: {} })
    await done

    expect(s.api.callsOf('deleteDevice')[0].args[0]).toBe(101)
    expect(await s.ops()).toEqual([])
    const saved = await s.outbox.readList(5)
    expect(saved.devices.map((d) => d.id)).toEqual([100])
  })

  it('deleted while its create is refused in flight: nothing is resurrected, the delete finds nothing', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    const inFlight = deferred()
    s.api.script('createDevice', () => inFlight.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)

    await s.outbox.addDelete(5, op.localId)
    inFlight.reject(apiError(422))
    await done

    expect(await find(s, op.id)).toBeUndefined()
    expect(s.api.count('deleteDevice')).toBe(0)
    expect(await s.ops()).toEqual([])
    expect((await s.outbox.readList(5)).devices.some((d) => d.client_uuid === op.clientUuid)).toBe(false)
  })
})

describe('photos', () => {
  it('a 422 from attach uploads again and attaches again, in the same flush', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    s.api.script('attachImage', apiError(422))
    await s.engine.flush()

    expect(s.photos.uploads).toHaveLength(2)
    expect(s.api.callsOf('attachImage').map((c) => c.args[1])).toEqual(['key-1', 'key-2'])
    expect(s.api.callsOf('attachImage').every((c) => c.args[2] === op.clientUuid)).toBe(true)
    expect(await s.ops()).toEqual([])
  })

  it('a second 422 refuses the photo', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    s.api.script('attachImage', apiError(422), apiError(422))
    await s.engine.flush()

    expect(s.photos.uploads).toHaveLength(2)
    expect(await find(s, op.id)).toMatchObject({ state: 'failed', mayBeOnServer: false })
    expect((await find(s, op.id)).lastError.code).toBe('photo_refused')
  })

  it('an unreadable photo fails the op and uploads nothing', async () => {
    const s = setup()
    const op = await s.outbox.addPhoto(5, 100, 'missing')
    await s.engine.flush()

    expect(s.photos.upload).not.toHaveBeenCalled()
    expect((await find(s, op.id)).lastError.code).toBe('photo_unreadable')
    expect(await find(s, op.id)).toMatchObject({ state: 'failed' })
  })

  it('an upload that gets no answer stops the flush', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    await s.outbox.addCreate(5, B)
    s.photos.uploadScript.push(noResponse())
    await s.engine.flush()

    expect(s.connectivity.reportNoResponse).toHaveBeenCalledTimes(1)
    expect(s.api.count('attachImage')).toBe(0)
    expect(s.api.count('createDevice')).toBe(0)
    expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 0 })
  })

  it('a stalled upload holds the line: nothing else is sent until it gives up', async () => {
    const s = setup()
    await seed(s, 'photo.add')
    await s.outbox.addCreate(5, B)
    const stalled = deferred()
    s.photos.uploadScript.push(() => stalled.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.api.names()).toEqual([])

    stalled.reject(noResponse())
    await done
    expect(s.api.names()).toEqual([])
  })

  it('a photo store that throws counts as unreadable', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    s.photos.get.mockRejectedValueOnce(new Error('idb'))
    await s.engine.flush()

    expect((await find(s, op.id)).lastError.code).toBe('photo_unreadable')
  })
})

describe('who may be sent for', () => {
  it('sends nothing for an op canSend refuses, and counts it as nothing; sends it once allowed', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.flags.can = false
    await s.engine.flush()

    expect(s.api.calls).toEqual([])
    expect(await find(s, op.id)).toMatchObject({ state: 'queued', attempts: 0, refusals: 0, lastError: null })
    expect(s.changes).toEqual([])

    s.flags.can = true
    await s.engine.flush()
    expect(await s.ops()).toEqual([])
  })

  it("never sends another person's changes", async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.state.user = 8
    await s.engine.flush()

    expect(s.api.calls).toEqual([])
    expect(await s.ops()).toHaveLength(1)
  })
})

describe('signing in and consent', () => {
  it('a 401 then a later success clears the sign-in request', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', apiError(401))
    await s.engine.flush()
    await s.engine.flush()

    expect(s.problems).toEqual([{ needsSignIn: true }, { needsSignIn: false }])
  })

  it('consent is reported and cleared the same way, once each', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', apiError(403, { reason: 'consent_required' }), apiError(403, { reason: 'consent_required' }))
    await s.engine.flush()
    await s.engine.flush()
    await s.engine.flush()

    expect(s.problems).toEqual([{ needsConsent: true }, { needsConsent: false }])
  })
})

describe('backing off and giving up', () => {
  it('waits 5 s, doubling to 5 min, on the monotonic clock', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', ...Array(9).fill(apiError(500)))
    await s.engine.flush()
    let calls = 1

    for (const wait of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]) {
      s.clock.t += wait - 1
      await s.engine.flush()
      expect(s.api.count('createDevice')).toBe(calls)
      s.clock.t += 1
      await s.engine.flush()
      calls += 1
      expect(s.api.count('createDevice')).toBe(calls)
    }
  })

  it('never fails work because the site is down', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, 100, B)
    s.api.script('createDevice', ...Array(40).fill(apiError(503)))
    s.api.script('updateDevice', ...Array(40).fill(apiError(503)))
    for (let i = 0; i < 12; i += 1) {
      s.clock.t += 400000
      await s.engine.flush()
    }

    expect((await find(s, op.id)).refusals).toBeGreaterThanOrEqual(5)
    expect(await find(s, op.id)).toMatchObject({ state: 'queued' })
  })

  it('fails an item the site refuses five times while it takes other requests', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, 100, B)
    s.api.script('createDevice', ...Array(5).fill(apiError(500)))
    for (let i = 0; i < 5; i += 1) {
      await s.engine.flush()
      s.clock.t += 400000
    }

    expect(await find(s, op.id)).toMatchObject({ state: 'failed' })
    expect((await find(s, op.id)).lastError).toMatchObject({ code: 'server_error', status: 500 })
  })

  it('a request that succeeded elsewhere (noteSuccess) counts too, but only after the first refusal', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.engine.noteSuccess()
    s.api.script('createDevice', ...Array(6).fill(apiError(500)))
    for (let i = 0; i < 5; i += 1) {
      await s.engine.flush()
      s.clock.t += 400000
    }
    expect(await find(s, op.id)).toMatchObject({ state: 'queued' })

    s.engine.noteSuccess()
    await s.engine.flush()
    expect(await find(s, op.id)).toMatchObject({ state: 'failed' })
    expect((await find(s, op.id)).lastError.code).toBe('server_error')
  })
})

describe('pause and resume', () => {
  it('finishes the request in flight, starts no new one until resumed', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addCreate(5, B)
    const first = deferred()
    s.api.script('createDevice', () => first.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)

    s.engine.pause()
    first.resolve({ id: 101, device: serverRow(101), stats: {} })
    await done
    expect(s.api.count('createDevice')).toBe(1)
    expect(await s.ops()).toHaveLength(1)

    await s.engine.flush()
    expect(s.api.count('createDevice')).toBe(1)

    await s.engine.resume()
    expect(s.api.count('createDevice')).toBe(2)
    expect(await s.ops()).toEqual([])
  })

  it('stop() ends sending for good', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.engine.stop()
    await s.engine.flush()

    expect(s.api.calls).toEqual([])
  })
})

describe('the refresh after a flush', () => {
  it('reads the list again and tries once more when the list changed under it', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    let reads = 0
    s.api.script('listDevices', async () => {
      reads += 1
      await s.outbox.completeDelete({ eventId: 5, deviceId: 999, localId: null, clientUuid: null, id: 'none' }, 999)

      return { data: [serverRow(100), serverRow(101)] }
    })
    const spy = vi.spyOn(s.outbox, 'saveServerList')
    await s.engine.flush()

    expect(reads).toBe(1)
    expect(spy.mock.calls.map((c) => c[2])).toEqual([1, 2])
    expect(spy.mock.results.length).toBe(2)
    expect((await s.outbox.readList(5)).hasServerCopy).toBe(true)
    expect(s.api.count('getEvent')).toBe(1)
  })

  it('ignores a failing refresh', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, 100, PAYLOAD)
    s.api.script('listDevices', apiError(500))
    s.api.script('getEvent', noResponse())
    await s.engine.flush()

    expect(s.api.count('getEvent')).toBe(1)
    expect(s.changes).toHaveLength(1)
    expect(s.changes[0]).toMatchObject({ completed: 2, allSent: true })
  })

  it('refreshes each touched event once and reports them', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addCreate(6, PAYLOAD)
    await s.outbox.addCreate(5, B)
    await s.engine.flush()

    expect(s.api.callsOf('listDevices').map((c) => c.args[0])).toEqual([5, 6])
    expect(s.changes[0]).toMatchObject({ events: [5, 6], completed: 3, allSent: true })
  })

  it('says allSent is false while the person still has items waiting', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, 100, PAYLOAD)
    s.api.script('updateDevice', apiError(422))
    await s.engine.flush()

    expect(s.changes[0]).toMatchObject({ completed: 1, allSent: false })
  })
})

describe('waitFor', () => {
  it('called before the flush: done, with what the server returned', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    const waiting = s.engine.waitFor(op.id, 5000)
    await s.engine.flush()

    const result = await waiting
    expect(result.status).toBe('done')
    expect(result.result).toMatchObject({ id: 101, device: { id: 101 } })
  })

  it('called during the flush that sends it', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    const inFlight = deferred()
    s.api.script('createDevice', () => inFlight.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)
    const waiting = s.engine.waitFor(op.id, 5000)
    inFlight.resolve({ id: 150, device: serverRow(150), stats: { a: 1 } })
    await done

    expect(await waiting).toEqual({ status: 'done', result: { id: 150, device: serverRow(150), stats: { a: 1 } } })
  })

  it('a refused op: status refused with the code and the error', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    const error = apiError(422, { errors: { brand: ['no'] } })
    s.api.script('createDevice', error)
    const waiting = s.engine.waitFor(op.id, 5000)
    await s.engine.flush()

    expect(await waiting).toEqual({ status: 'refused', error, code: 'invalid' })
  })

  it('pending after the time given', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    const waiting = s.engine.waitFor(op.id, 500)
    await vi.advanceTimersByTimeAsync(499)
    let settled = false
    waiting.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(await waiting).toEqual({ status: 'pending' })
  })

  it('pending at once when the flush stops without settling it', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', noResponse())
    const waiting = s.engine.waitFor(op.id, 60000)
    await s.engine.flush()

    expect(await waiting).toEqual({ status: 'pending' })
  })

  it('pending when the op was skipped behind another of its item', async () => {
    const s = setup()
    const a = await s.outbox.addCreate(5, PAYLOAD)
    s.photos.put('p1')
    const photo = await s.outbox.addPhoto(5, a.localId, 'p1')
    s.api.script('createDevice', apiError(422))
    const waiting = s.engine.waitFor(photo.id, 60000)
    await s.engine.flush()

    expect(await waiting).toEqual({ status: 'pending' })
  })

  it('forgets a refusal when the same op is sent again: the corrected save is judged on its own answer', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', apiError(422))
    await s.engine.flush()
    expect((await s.engine.waitFor(op.id, 10)).status).toBe('refused')

    // The person corrects the item: same op, put back in the list and sent again.
    await s.outbox.addUpdate(5, op.localId, { ...PAYLOAD, brand: 'Fixed' })
    const inFlight = deferred()
    s.api.script('createDevice', () => inFlight.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)
    const waiting = s.engine.waitFor(op.id, 60000)
    inFlight.resolve({ id: 150, device: serverRow(150), stats: {} })
    await done

    expect((await waiting).status).toBe('done')
  })

  it('an op that finished before waitFor was called is still reported done', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.flush()

    expect((await s.engine.waitFor(op.id, 10)).status).toBe('done')
  })
})

describe('when the waiting list itself fails', () => {
  it('flush() does not reject, nothing more is sent, and the storage problem is reported then cleared', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addCreate(5, B)
    const original = s.outbox.completeCreate
    s.outbox.completeCreate = vi.fn().mockRejectedValueOnce(new Error('QuotaExceededError'))
    await expect(s.engine.flush()).resolves.toBeUndefined()

    expect(s.problems).toEqual([{ storage: true }])
    expect(s.api.count('createDevice')).toBe(1)

    s.outbox.completeCreate = original
    await s.engine.flush()
    expect(s.problems).toEqual([{ storage: true }, { storage: false }])
  })

  it('a list that cannot be read stops the flush quietly', async () => {
    const s = setup()
    s.outbox.ops = vi.fn().mockRejectedValue(new Error('boom'))
    await expect(s.engine.flush()).resolves.toBeUndefined()

    expect(s.problems).toEqual([{ storage: true }])
  })

  it('a callback that throws does not stop the sending', async () => {
    const t = setup()
    const engine = createSyncEngine({
      outbox: t.outbox,
      photos: t.photos,
      api: t.api,
      connectivity: t.connectivity,
      canSend: () => true,
      onChange: () => {
        throw new Error('listener')
      },
    })
    await t.outbox.addCreate(5, PAYLOAD)
    await expect(engine.flush()).resolves.toBeUndefined()
    expect(await t.ops()).toEqual([])
  })
})

describe('the 30 second timer', () => {
  it('tries again every 30 s while something sendable waits and the app is visible', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', noResponse())
    await s.engine.flush()
    expect(s.api.count('createDevice')).toBe(1)

    await vi.advanceTimersByTimeAsync(29999)
    expect(s.api.count('createDevice')).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.api.count('createDevice')).toBe(2)
    expect(await s.ops()).toEqual([])
  })

  it('does not run while the app is hidden, nor when nothing is sendable', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', noResponse())
    s.flags.visible = false
    await s.engine.flush()
    await vi.advanceTimersByTimeAsync(120000)
    expect(s.api.count('createDevice')).toBe(1)

    const t = setup()
    const op = await t.outbox.addCreate(5, PAYLOAD)
    t.api.script('createDevice', apiError(422))
    await t.engine.flush()
    expect((await find(t, op.id)).state).toBe('failed')
    await vi.advanceTimersByTimeAsync(120000)
    expect(t.api.count('createDevice')).toBe(1)
  })

  it('stop() cancels it', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', noResponse())
    await s.engine.flush()
    s.engine.stop()
    await vi.advanceTimersByTimeAsync(120000)

    expect(s.api.count('createDevice')).toBe(1)
  })
})

describe('the person changing while a request is being prepared', () => {
  it('a photo whose person signed out during the upload is not attached with the next person', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    const held = deferred()
    s.photos.uploadScript.push(() => held.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(10)
    s.state.user = 8
    held.resolve('key-x')
    await done

    expect(s.api.count('attachImage')).toBe(0)
    expect(await find(s, op.id)).toMatchObject({ state: 'queued', refusals: 0 })
  })
})

describe('an op that never gets an answer', () => {
  it('does not keep the items of other lanes from being sent', async () => {
    const s = setup()
    await seed(s, 'photo.add')
    await s.outbox.addCreate(5, B)
    s.photos.upload.mockImplementation(async () => {
      throw noResponse()
    })
    for (let i = 0; i < 20; i += 1) {
      s.clock.t += 31000
      await s.engine.flush()
    }

    expect(s.api.count('createDevice')).toBe(1)
  })

  it('is tried again in its turn once the others are sent', async () => {
    const s = setup()
    const op = await seed(s, 'photo.add')
    await s.outbox.addCreate(5, B)
    s.photos.uploadScript.push(noResponse())
    await s.engine.flush()
    await s.engine.flush()

    expect(s.api.count('createDevice')).toBe(1)
    expect(await find(s, op.id)).toBeUndefined()
  })
})

describe('changes behind one the site refused', () => {
  it('a refused photo does not hold back a later edit of the same item', async () => {
    const s = setup()
    const photo = await seed(s, 'photo.add')
    s.api.script('attachImage', apiError(422), apiError(422))
    await s.engine.flush()
    expect((await find(s, photo.id)).state).toBe('failed')

    await s.outbox.addUpdate(5, 100, B)
    await s.engine.flush()

    expect(s.api.callsOf('updateDevice').map((c) => c.args[1].brand)).toEqual(['Other'])
    expect((await s.ops()).map((o) => o.id)).toEqual([photo.id])
  })

  it('a refused item holds back its own photo, and nothing is woken to try it', async () => {
    const s = setup()
    const item = await s.outbox.addCreate(5, PAYLOAD)
    s.photos.put('p1')
    await s.outbox.addPhoto(5, item.localId, 'p1')
    s.api.script('createDevice', apiError(422))
    await s.engine.flush()

    expect((await find(s, item.id)).state).toBe('failed')
    expect(s.photos.uploads).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the sign in and consent requests', () => {
  it('are dropped when someone else is signed in and has nothing to send', async () => {
    const s = setup()
    await s.outbox.addUpdate(5, 100, PAYLOAD)
    s.api.script('updateDevice', apiError(401))
    await s.engine.flush()
    expect(s.problems).toEqual([{ needsSignIn: true }])

    s.state.user = 8
    await s.engine.flush()
    expect(s.problems).toEqual([{ needsSignIn: true }, { needsSignIn: false }])
  })
})

describe('a list reply with an element that is not an item', () => {
  it('is treated as an answer that is not the server\'s, not as a storage problem', async () => {
    const s = setup()
    const op = await s.outbox.addCreate(5, PAYLOAD)
    s.api.script('createDevice', noResponse())
    await s.engine.flush()
    await s.outbox.addDelete(5, op.localId)
    s.api.script('listDevices', { data: [null] })
    await s.engine.flush()

    expect(s.problems.some((p) => p.storage)).toBe(false)
    expect(s.connectivity.reportNoResponse).toHaveBeenCalledTimes(2)
    expect((await s.ops()).every((o) => o.state !== 'sending')).toBe(true)
  })
})

describe('no signal', () => {
  const HOURS = 3600 * 1000

  it('six hours offline with items waiting make no send attempts', async () => {
    const s = setup()
    s.connectivity.online = false
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addUpdate(5, 100, B)
    await s.outbox.removePhoto(5, 100, { idxref: 3 })
    await s.engine.start()
    await vi.advanceTimersByTimeAsync(6 * HOURS)

    expect(s.api.calls).toEqual([])
    expect(s.photos.uploads).toEqual([])
    for (const op of await s.ops()) {
      expect(op).toMatchObject({ state: 'queued', mayBeOnServer: false, attempts: 0 })
    }
  })

  it('a flush while offline sends nothing and returns at once', async () => {
    const s = setup()
    s.connectivity.online = false
    await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.flush()
    const waited = s.engine.waitFor((await s.ops())[0].id, 4000)
    s.engine.kick()
    await expect(waited).resolves.toEqual({ status: 'pending' })

    expect(s.api.calls).toEqual([])
  })

  it('the first pass after the signal returns sends everything, and the timer runs again', async () => {
    const s = setup()
    s.connectivity.online = false
    await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.start()
    await vi.advanceTimersByTimeAsync(2 * HOURS)
    expect(s.api.calls).toEqual([])

    s.connectivity.online = true
    await s.engine.kick()

    expect(s.api.count('createDevice')).toBe(1)
    expect(await s.ops()).toEqual([])
  })

  it('does not keep a timer for a queue that cannot be sent', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.connectivity.online = false
    s.api.script('createDevice', noResponse())
    s.connectivity.online = true
    await s.engine.flush()
    s.connectivity.online = false
    await s.engine.flush()
    const before = s.api.calls.length
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)

    expect(s.api.calls.length).toBe(before)
  })

  it('an item added offline and then edited goes as one create with the merged values', async () => {
    const s = setup()
    s.connectivity.online = false
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.kick()
    await s.outbox.addUpdate(5, op.localId, { ...PAYLOAD, brand: 'Edited' })
    await s.engine.kick()
    expect(s.api.calls).toEqual([])

    s.connectivity.online = true
    await s.engine.kick()

    expect(s.api.names().filter((n) => n === 'createDevice' || n === 'updateDevice')).toEqual(['createDevice'])
    expect(s.api.callsOf('createDevice')[0].args[0].brand).toBe('Edited')
  })

  it('an item added offline and then deleted leaves nothing to send', async () => {
    const s = setup()
    s.connectivity.online = false
    const op = await s.outbox.addCreate(5, PAYLOAD)
    await s.engine.kick()
    await s.outbox.addDelete(5, op.localId)
    await s.engine.kick()

    expect(await s.ops()).toEqual([])
    s.connectivity.online = true
    await s.engine.kick()
    expect(s.api.calls.filter((c) => c.name !== 'getEvent' && c.name !== 'listDevices')).toEqual([])
  })

  it('sending in the middle of a pass stops when the signal goes', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    await s.outbox.addCreate(5, B)
    s.api.script('createDevice', () => {
      s.connectivity.online = false

      return { id: 101, device: serverRow(101), stats: {} }
    })
    await s.engine.flush()

    expect(s.api.count('createDevice')).toBe(1)
    expect(await s.ops()).toHaveLength(1)
  })
})

describe('the saved list belongs to the person who asked', () => {
  it('the sender does not save a refreshed list under someone who signed in meanwhile', async () => {
    const s = setup()
    await s.outbox.addUpdate(5, 100, B)
    const gate = deferred()
    s.api.script('listDevices', () => gate.promise)
    const done = s.engine.flush()
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(s.api.count('listDevices')).toBe(1))

    s.state.owner = 'tok2'
    gate.resolve({ data: [serverRow(100, { brand: 'Mine' })] })
    await done

    expect((await s.storage.all('eventDevices')).map((r) => r.key)).not.toContain('tok2|5')
    expect((await s.storage.all('eventDevices')).every((r) => r.devices === null)).toBe(true)
  })
})

describe('removing a photo whose upload reply was lost', () => {
  async function lost(images) {
    const s = setup()
    s.photos.put('p1')
    const add = await s.outbox.addPhoto(5, 100, 'p1')
    await s.outbox.markSending(add)
    await s.outbox.markQueued(add)
    await s.outbox.removePhoto(5, 100, { photoId: 'p1' })
    s.api.script('listDevices', () => ({ data: [serverRow(100, { images: images(add.clientUuid) })] }))
    await s.engine.flush()

    return s
  }

  it('deletes the image found by client uuid, by its idxref', async () => {
    const s = await lost((uuid) => [
      { id: 1, idxref: 4, path: 'x.jpg', client_uuid: null },
      { id: 2, idxref: 9, path: 'y.jpg', client_uuid: uuid },
    ])

    expect(s.api.callsOf('deleteImage')[0].args).toEqual([100, 9])
    expect(await s.ops()).toEqual([])
  })

  it('completes quietly when no image carries it', async () => {
    const s = await lost(() => [{ id: 1, idxref: 4, path: 'x.jpg', client_uuid: null }])

    expect(s.api.count('deleteImage')).toBe(0)
    expect(await s.ops()).toEqual([])
  })
})

describe('a wrong offline reading', () => {
  it('Send now probes first and sends when the probe finds the signal', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.connectivity.online = false
    s.connectivity.check = vi.fn(async () => {
      s.connectivity.online = true

      return true
    })
    await s.engine.flush()

    expect(s.connectivity.check).toHaveBeenCalledTimes(1)
    expect(s.api.count('createDevice')).toBe(1)
  })

  it('a probe that keeps failing does not stop sending for ever', async () => {
    const s = setup()
    await s.outbox.addCreate(5, PAYLOAD)
    s.connectivity.online = false
    s.connectivity.failedProbes = 3
    s.connectivity.check = vi.fn(async () => false)
    s.connectivity.reportResponse = vi.fn(() => {
      s.connectivity.online = true
    })
    await s.engine.start()
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)

    expect(s.api.count('createDevice')).toBe(1)
    expect(await s.ops()).toEqual([])
  })
})
