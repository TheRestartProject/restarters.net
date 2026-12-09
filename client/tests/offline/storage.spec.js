import 'fake-indexeddb/auto'
import { describe, expect, it, afterEach, vi } from 'vitest'
import { createMemoryStorage, openIdbStorage } from '../../app/offline/storage.js'

let n = 0
const opened = []

const adapters = {
  memory: async () => createMemoryStorage(),
  indexeddb: async () => {
    const s = await openIdbStorage({ name: `test-${Date.now()}-${n++}` })
    opened.push(s)

    return s
  },
}

afterEach(() => {
  opened.splice(0).forEach((s) => s.close())
})

describe.each(Object.entries(adapters))('storage (%s)', (_label, make) => {
  it('puts, gets, lists and deletes records in each store', async () => {
    const s = await make()

    await s.put('cache', { key: 'a', body: 1 })
    await s.put('cache', { key: 'b', body: 2 })
    await s.put('outbox', { id: 'op1', seq: 1 })
    await s.put('photos', { id: 'p1', size: 3 })
    await s.put('eventDevices', { key: 'o|1', devices: [] })

    expect(await s.get('cache', 'a')).toEqual({ key: 'a', body: 1 })
    expect(await s.get('cache', 'missing')).toBeUndefined()
    expect((await s.all('cache')).map((r) => r.key).sort()).toEqual(['a', 'b'])
    expect(await s.get('outbox', 'op1')).toEqual({ id: 'op1', seq: 1 })
    expect(await s.get('photos', 'p1')).toEqual({ id: 'p1', size: 3 })
    expect(await s.get('eventDevices', 'o|1')).toEqual({ key: 'o|1', devices: [] })

    await s.del('cache', 'a')
    expect(await s.get('cache', 'a')).toBeUndefined()
    expect(await s.all('cache')).toHaveLength(1)

    await s.clear('cache')
    expect(await s.all('cache')).toEqual([])
    expect(await s.get('outbox', 'op1')).toBeDefined()
  })

  it('put replaces the record with the same key', async () => {
    const s = await make()
    await s.put('cache', { key: 'a', body: 1 })
    await s.put('cache', { key: 'a', body: 2 })
    expect(await s.all('cache')).toEqual([{ key: 'a', body: 2 }])
  })

  it('kv sugar stores plain values by key', async () => {
    const s = await make()

    expect(await s.kvGet('seq')).toBeUndefined()
    await s.kvSet('seq', 7)
    await s.kvSet('obj', { a: [1, 2] })
    expect(await s.kvGet('seq')).toBe(7)
    expect(await s.kvGet('obj')).toEqual({ a: [1, 2] })
    await s.kvDel('seq')
    expect(await s.kvGet('seq')).toBeUndefined()
    expect(await s.get('kv', 'obj')).toEqual({ key: 'obj', value: { a: [1, 2] } })
  })

  it('rejects an unknown store', async () => {
    const s = await make()
    await expect(s.get('nope', 'x')).rejects.toThrow()
  })

  it('writes nothing when the function passed to transact throws', async () => {
    const s = await make()
    await s.put('kv', { key: 'keep', value: 1 })

    await expect(
      s.transact(['kv', 'outbox'], 'readwrite', async (tx) => {
        await tx.put('kv', { key: 'new', value: 2 })
        await tx.put('kv', { key: 'keep', value: 99 })
        await tx.put('outbox', { id: 'o', seq: 1 })
        await tx.del('kv', 'keep')
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')

    expect(await s.kvGet('new')).toBeUndefined()
    expect(await s.kvGet('keep')).toBe(1)
    expect(await s.all('outbox')).toEqual([])
  })

  it('returns what the function returns and sees its own writes', async () => {
    const s = await make()
    const out = await s.transact(['kv'], 'readwrite', async (tx) => {
      await tx.put('kv', { key: 'a', value: 1 })

      return (await tx.get('kv', 'a')).value + 1
    })
    expect(out).toBe(2)
    expect(await s.kvGet('a')).toBe(1)
  })

  it('refuses writes in a readonly transaction', async () => {
    const s = await make()
    await expect(
      s.transact(['kv'], 'readonly', (tx) => tx.put('kv', { key: 'a', value: 1 }))
    ).rejects.toThrow()
    expect(await s.kvGet('a')).toBeUndefined()
  })

  it('keeps both writes from overlapping transactions on different keys', async () => {
    const s = await make()
    const slow = (key) =>
      s.transact(['kv'], 'readwrite', async (tx) => {
        await tx.all('kv')
        await tx.put('kv', { key, value: key })
        await tx.all('kv')
      })

    await Promise.all([slow('a'), slow('b')])

    expect(await s.kvGet('a')).toBe('a')
    expect(await s.kvGet('b')).toBe('b')
  })

  it('makes read-modify-write atomic: 50 concurrent increments end at 50', async () => {
    const s = await make()
    const increment = () =>
      s.transact(['kv'], 'readwrite', async (tx) => {
        const current = (await tx.get('kv', 'counter'))?.value ?? 0
        await tx.put('kv', { key: 'counter', value: current + 1 })
      })

    await Promise.all(Array.from({ length: 50 }, increment))

    expect(await s.kvGet('counter')).toBe(50)
  })

  it('returns copies, so mutating a result does not change what is stored', async () => {
    const s = await make()
    const original = { key: 'a', nested: { n: 1 } }
    await s.put('cache', original)

    original.nested.n = 5
    const first = await s.get('cache', 'a')
    expect(first.nested.n).toBe(1)

    first.nested.n = 9
    ;(await s.all('cache'))[0].nested.n = 8
    expect((await s.get('cache', 'a')).nested.n).toBe(1)
  })

  it('round-trips ArrayBuffer values', async () => {
    const s = await make()
    const bytes = new Uint8Array([1, 2, 3, 250]).buffer
    await s.put('photos', { id: 'p', bytes })

    const back = (await s.get('photos', 'p')).bytes
    expect(Array.from(new Uint8Array(back))).toEqual([1, 2, 3, 250])
    expect(back).not.toBe(bytes)
  })

  it('returns all() in IndexedDB key order whatever the insertion order', async () => {
    const s = await make()
    await s.put('outbox', { id: 'b' })
    await s.put('outbox', { id: 'a' })
    await s.put('photos', { id: 10 })
    await s.put('photos', { id: 9 })
    await s.put('photos', { id: 'x' })

    expect((await s.all('outbox')).map((r) => r.id)).toEqual(['a', 'b'])
    expect((await s.all('photos')).map((r) => r.id)).toEqual([9, 10, 'x'])
  })

  it('rejects keys IndexedDB cannot hold', async () => {
    const s = await make()
    await expect(s.put('outbox', { id: true })).rejects.toBeDefined()
    await expect(s.put('outbox', { id: {} })).rejects.toBeDefined()
    await expect(s.put('outbox', { id: NaN })).rejects.toBeDefined()
    expect(await s.all('outbox')).toEqual([])
  })
})

describe('openIdbStorage', () => {
  it('keeps its data when the database is opened again', async () => {
    const name = `reopen-${Date.now()}`
    const first = await openIdbStorage({ name })
    await first.kvSet('x', 'kept')
    await first.put('outbox', { id: 'o1', seq: 1 })
    first.close()

    const second = await openIdbStorage({ name })
    opened.push(second)
    expect(await second.kvGet('x')).toBe('kept')
    expect(await second.get('outbox', 'o1')).toEqual({ id: 'o1', seq: 1 })
  })

  it('rejects when indexedDB is undefined', async () => {
    const saved = globalThis.indexedDB
    delete globalThis.indexedDB
    try {
      await expect(openIdbStorage()).rejects.toThrow()
    } finally {
      globalThis.indexedDB = saved
    }
  })

  it('rejects, rather than hangs, when the transaction aborts', async () => {
    const s = await openIdbStorage({ name: `abort-${Date.now()}` })
    opened.push(s)

    await expect(
      s.transact(['kv'], 'readwrite', async (tx) => {
        await tx.put('kv', { key: 'a', value: 1 })
        // A duplicate key on add is not available through tx, so force a
        // constraint failure with a record that has no key.
        await tx.put('kv', { value: 2 })
      })
    ).rejects.toBeDefined()
    expect(await s.kvGet('a')).toBeUndefined()
  })

  it('does not report success when fn outlives the transaction', async () => {
    const s = await openIdbStorage({ name: `early-${Date.now()}` })
    opened.push(s)

    await expect(
      s.transact(['kv'], 'readwrite', async (tx) => {
        await tx.put('kv', { key: 'b', value: 1 })
        await new Promise((r) => setTimeout(r, 5))
        try {
          await tx.put('kv', { key: 'c', value: 2 })
        } catch {
          // a fn that swallows the error must still not look successful
        }
      })
    ).rejects.toThrow(/closed before fn finished/)
  })

  it('closes its connection when another tab wants to upgrade', async () => {
    const name = `upgrade-${Date.now()}`
    const s = await openIdbStorage({ name })
    opened.push(s)

    const upgraded = await new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 2)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
      req.onblocked = () => reject(new Error('upgrade blocked by a held connection'))
    })
    upgraded.close()
  })

  it('closes a connection that arrives after the open was reported blocked', async () => {
    let req
    const fake = {
      open() {
        req = {}

        return req
      },
    }
    const pending = openIdbStorage({ indexedDB: fake })
    req.onblocked()
    await expect(pending).rejects.toThrow(/blocked/)

    const close = vi.fn()
    req.result = { close }
    req.onsuccess()
    expect(close).toHaveBeenCalled()
  })
})
