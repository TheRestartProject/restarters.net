import { vi } from 'vitest'
import { createSyncEngine } from '../../app/offline/sync.js'
import { harness, serverRow } from './outboxHarness.js'

export const PAYLOAD = { category: 11, age: 0, estimate: 0, item_type: 'Laptop', brand: 'Acme' }

export function apiError(status, data = {}) {
  const e = new Error(`HTTP ${status}`)
  e.name = 'APIError'
  e.status = status
  e.data = data
  return e
}

export function noResponse() {
  const e = new Error('offline')
  e.name = 'APIError'
  e.status = null
  e.offline = true
  return e
}

/** A promise the test settles later. */
export function deferred() {
  let resolve
  let reject
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}

/**
 * An api whose calls are recorded and answered from a script. api.script(name, ...answers):
 * an Error instance is thrown, a function is called with the arguments, a promise is awaited,
 * anything else is returned. With no scripted answer left, a small fake server answers.
 */
export function fakeApi(server = { devices: [], next: 100 }) {
  const calls = []
  const scripts = {}
  const defaults = {
    createDevice: (body) => {
      let device = server.devices.find((d) => body.client_uuid && d.client_uuid === body.client_uuid)
      if (!device) {
        device = serverRow(server.next++, { client_uuid: body.client_uuid, eventid: body.eventid, brand: body.brand })
        server.devices.push(device)
      }

      return { id: device.id, device, stats: {} }
    },
    updateDevice: (id, body) => {
      const device = { ...serverRow(id), ...server.devices.find((d) => d.id === id), brand: body.brand }
      server.devices = server.devices.map((d) => (d.id === id ? device : d))

      return { id, device, stats: {} }
    },
    deleteDevice: (id) => {
      server.devices = server.devices.filter((d) => d.id !== id)

      return { id, stats: {} }
    },
    listDevices: () => ({ data: server.devices.map((d) => ({ ...d })) }),
    attachImage: () => ({ data: { image_url: '/uploads/x.jpg' } }),
    deleteImage: () => ({ success: true }),
    getEvent: () => ({ data: { id: 5 } }),
  }
  const api = { calls, server, defaults, script: (name, ...answers) => (scripts[name] = [...(scripts[name] || []), ...answers]) }
  for (const name of Object.keys(defaults)) {
    api[name] = async (...args) => {
      calls.push({ name, args })
      const queue = scripts[name]
      const next = queue?.length ? queue.shift() : defaults[name]
      const answer = typeof next === 'function' ? await next(...args) : await next
      if (answer instanceof Error) {
        throw answer
      }

      return answer
    }
  }
  api.names = () => calls.map((c) => c.name)
  api.count = (name) => calls.filter((c) => c.name === name).length
  api.callsOf = (name) => calls.filter((c) => c.name === name)

  return api
}

export function fakePhotos() {
  const store = new Map()
  const uploads = []
  const uploadScript = []
  let n = 0

  return {
    store,
    uploads,
    uploadScript,
    put: (id, size = 100) => store.set(id, { blob: { id, size }, type: 'image/jpeg', size }),
    get: vi.fn(async (id) => store.get(id) ?? null),
    upload: vi.fn(async (blob) => {
      uploads.push(blob)
      const next = uploadScript.length ? uploadScript.shift() : undefined
      const answer = typeof next === 'function' ? await next(blob) : await next
      if (answer instanceof Error) {
        throw answer
      }

      return answer ?? `key-${++n}`
    }),
  }
}

/** Everything a sync test needs, over the real waiting list on memory storage. */
export function setup({ user = 7, withLocks = false } = {}) {
  const h = harness({ user })
  const api = fakeApi({ devices: [serverRow(100)], next: 101 })
  const photos = fakePhotos()
  const connectivity = { online: true, reportNoResponse: vi.fn(), reportResponse: vi.fn() }
  const clock = { t: 1000 }
  const flags = { can: true, visible: true }
  const problems = []
  const changes = []
  const lockCalls = []
  const locks = withLocks ? { request: (name, fn) => (lockCalls.push(name), Promise.resolve().then(fn)) } : null
  const engine = createSyncEngine({
    outbox: h.outbox,
    photos,
    api,
    connectivity,
    canSend: (op) => flags.can && op.userId === h.state.user,
    onChange: (c) => changes.push(c),
    onProblem: (p) => problems.push(p),
    monotonicNow: () => clock.t,
    isVisible: () => flags.visible,
    locks,
  })
  const ops = () => h.outbox.ops()

  return { ...h, api, photos, connectivity, clock, flags, problems, changes, engine, ops, lockCalls }
}

/** One op of each kind against item 100 (a server item). */
export async function seed(s, kind) {
  switch (kind) {
    case 'device.create':
      return s.outbox.addCreate(5, PAYLOAD)
    case 'device.update':
      return s.outbox.addUpdate(5, 100, { ...PAYLOAD, brand: 'Beta' })
    case 'device.delete':
      return s.outbox.addDelete(5, 100)
    case 'photo.add':
      s.photos.put('p1')

      return s.outbox.addPhoto(5, 100, 'p1')
    default:
      return s.outbox.removePhoto(5, 100, { idxref: 3 })
  }
}

export const METHOD = {
  'device.create': 'createDevice',
  'device.update': 'updateDevice',
  'device.delete': 'deleteDevice',
  'photo.add': 'attachImage',
  'photo.remove': 'deleteImage',
}
