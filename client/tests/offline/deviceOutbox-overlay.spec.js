import { describe, expect, it } from 'vitest'
import { applyOutbox } from '../../app/offline/deviceOutbox.js'
import { CATEGORIES, laptop, serverRow } from './outboxHarness.js'

let seq = 0
const op = (kind, fields = {}) => ({
  id: `op-${++seq}`,
  seq,
  userId: 7,
  eventId: 5,
  kind,
  deviceId: null,
  localId: null,
  clientUuid: null,
  payload: null,
  photoId: null,
  idxref: null,
  state: 'queued',
  mayBeOnServer: false,
  cancelled: false,
  lastError: null,
  ...fields,
})
const create = (localId, clientUuid, payload = laptop(), fields = {}) =>
  op('device.create', { localId, clientUuid, payload, ...fields })
const show = (rows, ops, idMap = {}) => applyOutbox(rows, ops, { idMap, categories: CATEGORIES, userId: 7 })

describe('what the event page shows while changes wait', () => {
  it('a waiting create is a made-up row with every field the list reads', () => {
    const rows = show([], [create(-1, 'cu-1', laptop({ problem: 'Will not start' }))])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: -1,
      client_uuid: 'cu-1',
      key: 'cu-1',
      eventid: 5,
      category: { id: 11, name: 'Laptop', powered: true },
      short_problem: 'Will not start',
      images: [],
      sync: 'queued',
      sync_error: null,
    })
  })

  it('an item whose reply was lost is shown once, as the server row, with the waiting edit applied', () => {
    const server = serverRow(90, { client_uuid: 'cu-1', brand: 'Acme' })
    const rows = show(
      [server],
      [create(-1, 'cu-1', laptop(), { state: 'queued', mayBeOnServer: true }), op('device.update', { localId: -1, payload: laptop({ brand: 'Edited' }) })],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 90, brand: 'Edited', key: 'cu-1', sync: 'queued' })
    expect(server.brand).toBe('Acme')
  })

  it('a row keeps its key when the local item becomes a server item', () => {
    const before = show([], [create(-1, 'cu-1')])
    const after = show([serverRow(90, { client_uuid: 'cu-1' })], [])
    expect(after[0].key).toBe(before[0].key)
    expect(show([serverRow(41)], [])[0].key).toBe('41')
  })

  it('a waiting delete hides the row addressed by id, by mapped id or by client_uuid', () => {
    const rows = [serverRow(40), serverRow(41), serverRow(42, { client_uuid: 'cu-9' })]
    expect(show(rows, [op('device.delete', { deviceId: 40 })]).map((r) => r.id)).toEqual([41, 42])
    expect(show(rows, [op('device.delete', { localId: -2 })], { '-2': 41 }).map((r) => r.id)).toEqual([40, 42])
    expect(show(rows, [op('device.delete', { localId: -3, clientUuid: 'cu-9' })]).map((r) => r.id)).toEqual([40, 41])
  })

  it('ops filed under a local id that has a server id apply to that server row', () => {
    const rows = show([serverRow(90, { client_uuid: 'cu-1' })], [op('device.update', { localId: -1, payload: laptop({ brand: 'Late' }) })], { '-1': 90 })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 90, brand: 'Late', sync: 'queued' })
  })

  it("ignores another person's ops", () => {
    const rows = show([serverRow(40)], [op('device.delete', { deviceId: 40, userId: 8 }), create(-1, 'cu-2', laptop(), { userId: 8 })])
    expect(rows.map((r) => r.id)).toEqual([40])
    expect(rows[0].sync).toBeUndefined()
  })

  it('an update clears omitted fields and applies the new category', () => {
    const base = serverRow(40, { model: 'X1', problem: 'Old' })
    const [row] = show([base], [op('device.update', { deviceId: 40, payload: { category: 22, age: 0, estimate: 0, item_type: 'Chair' } })])
    expect(row).toMatchObject({ model: null, problem: null, short_problem: '', category: { id: 22, name: 'Chair', powered: false } })
  })

  it('sync is the lane\'s worst state and sync_error its first error code', () => {
    const lane = [
      op('device.update', { deviceId: 40, payload: laptop(), state: 'sending' }),
      op('device.update', { deviceId: 40, payload: laptop(), state: 'failed', lastError: { code: 'invalid', status: 422 } }),
      op('device.update', { deviceId: 40, payload: laptop(), state: 'queued' }),
    ]
    const [row] = show([serverRow(40)], lane)
    expect(row).toMatchObject({ sync: 'failed', sync_error: 'invalid' })
    expect(show([serverRow(40)], [lane[0], lane[2]])[0]).toMatchObject({ sync: 'sending', sync_error: null })
    expect(show([serverRow(41)], lane)[0].sync).toBeUndefined()
  })

  it('lists waiting photos with their state, and hides an image with a waiting removal', () => {
    const server = serverRow(40, { images: [{ id: 1, idxref: 7 }, { id: 2, idxref: 8 }] })
    const [row] = show(
      [server],
      [
        op('photo.add', { deviceId: 40, photoId: 'p1', state: 'sending', clientUuid: 'pu' }),
        op('photo.add', { deviceId: 40, photoId: 'p2' }),
        op('photo.remove', { deviceId: 40, idxref: 7 }),
      ],
    )
    expect(row.pending_images).toEqual([
      { photoId: 'p1', state: 'sending' },
      { photoId: 'p2', state: 'queued' },
    ])
    expect(row.images.map((i) => i.idxref)).toEqual([8])
    expect(row.sync).toBe('sending')
    expect(server.images).toHaveLength(2)
  })

  it('hides an image with a waiting removal whether it is addressed by idxref or by client uuid', () => {
    const server = serverRow(40, {
      images: [
        { id: 1, idxref: 7, path: 'a.jpg', client_uuid: null },
        { id: 2, idxref: 8, path: 'b.jpg', client_uuid: 'pu-8' },
        { id: 3, idxref: 9, path: 'c.jpg', client_uuid: 'pu-9' },
      ],
    })
    const [byUuid] = show([server], [op('photo.remove', { deviceId: 40, localId: null, clientUuid: 'pu-8' })])
    expect(byUuid.images.map((i) => i.idxref)).toEqual([7, 9])

    const [byRef] = show([server], [op('photo.remove', { deviceId: 40, idxref: 9 })])
    expect(byRef.images.map((i) => i.idxref)).toEqual([7, 8])
  })

  it('a waiting photo on a waiting create shows on the made-up row, and a photo uuid is not mistaken for the item\'s', () => {
    const rows = show(
      [serverRow(90, { client_uuid: 'pu' })],
      [create(-1, 'cu-1'), op('photo.add', { localId: -1, photoId: 'p1', clientUuid: 'pu' })],
    )
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.id === -1).pending_images).toHaveLength(1)
  })

  it('a create deleted before it was sent leaves nothing, a cancelled create leaves nothing', () => {
    expect(show([], [create(-1, 'cu-1', laptop(), { cancelled: true }), op('device.delete', { localId: -1, clientUuid: 'cu-1' })])).toEqual([])
  })

  it('keeps server order, then waiting creates in the order they were made', () => {
    const rows = show([serverRow(2), serverRow(1)], [create(-1, 'a'), create(-2, 'b')])
    expect(rows.map((r) => r.id)).toEqual([2, 1, -1, -2])
  })

  it('does not change the lists it is given', () => {
    const server = [serverRow(40)]
    const ops = [op('device.update', { deviceId: 40, payload: laptop({ brand: 'Z' }) })]
    const copy = structuredClone({ server, ops })
    show(server, ops)
    expect({ server, ops }).toEqual(copy)
  })

  it('a waiting update for an item that is not in the list shows nothing', () => {
    expect(show([], [op('device.update', { deviceId: 99, payload: laptop() })])).toEqual([])
  })
})
