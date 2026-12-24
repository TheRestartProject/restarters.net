import { createMemoryStorage } from '../../app/offline/storage.js'
import { createDeviceOutbox } from '../../app/offline/deviceOutbox.js'

export const CATEGORIES = [
  { id: 11, name: 'Laptop', powered: true },
  { id: 22, name: 'Chair', powered: false },
]

export function laptop(extra = {}) {
  return { category: 11, age: 0, estimate: 0, item_type: 'Laptop', brand: 'Acme', ...extra }
}

export function serverRow(id, extra = {}) {
  return {
    id,
    eventid: 5,
    client_uuid: null,
    category: { id: 11, name: 'Laptop', powered: true },
    item_type: 'Laptop',
    brand: 'Acme',
    model: null,
    age: 0,
    estimate: 0,
    problem: null,
    short_problem: '',
    notes: null,
    reference: null,
    images: [],
    created_at: '2026-12-01T10:00:00+00:00',
    ...extra,
  }
}

/** A waiting list over the given storage, with a counting uuid and a clock that moves on by itself. */
export function harness({ storage = createMemoryStorage(), user = 7, categories = CATEGORIES } = {}) {
  let n = 0
  let t = 1000
  const state = { user, categories, owner: 'tok1' }
  const outbox = createDeviceOutbox({
    storage,
    userId: () => state.user,
    owner: () => state.owner,
    newUuid: () => `uuid-${++n}`,
    now: () => (t += 10),
    categories: () => state.categories,
  })

  return { storage, outbox, state }
}
