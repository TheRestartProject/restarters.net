// Storage for the offline layer: one interface, two adapters. The IndexedDB one
// is the real thing; the memory one is for tests and is never a silent
// fallback in the app (queued work in memory would be lost with the process).

export const STORES = ['cache', 'eventDevices', 'outbox', 'photos', 'kv']

const KEY_PATHS = {
  cache: 'key',
  eventDevices: 'key',
  outbox: 'id',
  photos: 'id',
  kv: 'key',
}

const DB_VERSION = 1

function keyOf(store, value) {
  return value?.[KEY_PATHS[store]]
}

// IndexedDB orders keys numbers, then dates, then strings, and rejects any
// other key type. The memory adapter follows suit so tests see what a phone sees.
function keyRank(key) {
  if (typeof key === 'number' && !Number.isNaN(key)) {
    return 0
  }
  if (key instanceof Date && !Number.isNaN(key.getTime())) {
    return 1
  }
  if (typeof key === 'string') {
    return 2
  }

  return -1
}

function compareKeys(a, b) {
  const ra = keyRank(a)
  const rb = keyRank(b)
  if (ra !== rb) {
    return ra - rb
  }
  const x = ra === 1 ? a.getTime() : a
  const y = ra === 1 ? b.getTime() : b

  return x < y ? -1 : x > y ? 1 : 0
}

function checkStore(store) {
  if (!(store in KEY_PATHS)) {
    throw new Error(`Unknown offline store: ${store}`)
  }
}

function withKv(adapter) {
  adapter.kvGet = async (key) => (await adapter.get('kv', key))?.value
  adapter.kvSet = (key, value) => adapter.put('kv', { key, value })
  adapter.kvDel = (key) => adapter.del('kv', key)

  return adapter
}

export function createMemoryStorage() {
  const data = Object.fromEntries(STORES.map((s) => [s, new Map()]))

  // Transactions run one at a time, which gives the same isolation as
  // IndexedDB's readwrite transactions on overlapping stores. Unlike
  // IndexedDB, a transaction here stays open while fn awaits a timer or a
  // fetch, so fn must not do that: on a phone the transaction would commit
  // early and transact would reject.
  let tail = Promise.resolve()

  function transact(storeNames, mode, fn) {
    const names = [...storeNames]
    try {
      names.forEach(checkStore)
    } catch (e) {
      return Promise.reject(e)
    }

    const run = async () => {
      const writable = mode === 'readwrite'
      // Work on copies so a throw leaves the real data untouched.
      const work = Object.fromEntries(names.map((s) => [s, new Map(data[s])]))
      const inside = (store) => {
        if (!work[store]) {
          throw new Error(`Store ${store} is not part of this transaction`)
        }

        return work[store]
      }
      const mustWrite = () => {
        if (!writable) {
          throw new Error('Transaction is read-only')
        }
      }

      const tx = {
        async get(store, key) {
          const v = inside(store).get(key)

          return v === undefined ? undefined : structuredClone(v)
        },
        async put(store, value) {
          mustWrite()
          const key = keyOf(store, value)
          if (key === undefined) {
            throw new Error(`Record for ${store} has no ${KEY_PATHS[store]}`)
          }
          if (keyRank(key) < 0) {
            throw new Error(`Record for ${store} has a key of an unsupported type`)
          }
          inside(store).set(key, structuredClone(value))
        },
        async del(store, key) {
          mustWrite()
          inside(store).delete(key)
        },
        async all(store) {
          return [...inside(store).entries()]
            .sort(([a], [b]) => compareKeys(a, b))
            .map(([, v]) => structuredClone(v))
        },
        async clear(store) {
          mustWrite()
          inside(store).clear()
        },
      }

      const result = await fn(tx)

      if (writable) {
        names.forEach((s) => {
          data[s] = work[s]
        })
      }

      return result
    }

    const next = tail.then(run, run)
    tail = next.catch(() => {})

    return next
  }

  const one = (store, mode, op) =>
    transact([store], mode, (tx) => op(tx))

  return withKv({
    transact,
    get: (store, key) => one(store, 'readonly', (tx) => tx.get(store, key)),
    put: (store, value) => one(store, 'readwrite', (tx) => tx.put(store, value)),
    del: (store, key) => one(store, 'readwrite', (tx) => tx.del(store, key)),
    all: (store) => one(store, 'readonly', (tx) => tx.all(store)),
    clear: (store) => one(store, 'readwrite', (tx) => tx.clear(store)),
    close() {},
  })
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
  })
}

export async function openIdbStorage({
  indexedDB = globalThis.indexedDB,
  name = 'restarters-offline',
} = {}) {
  if (!indexedDB) {
    throw new Error('IndexedDB is not available')
  }

  const db = await new Promise((resolve, reject) => {
    let rejected = false
    const giveUp = (e) => {
      rejected = true
      reject(e)
    }
    let opened
    try {
      opened = indexedDB.open(name, DB_VERSION)
    } catch (e) {
      giveUp(e)

      return
    }
    opened.onupgradeneeded = () => {
      const upgrading = opened.result
      for (const store of STORES) {
        if (!upgrading.objectStoreNames.contains(store)) {
          upgrading.createObjectStore(store, { keyPath: KEY_PATHS[store] })
        }
      }
    }
    opened.onsuccess = () => {
      // The open request outlives a blocked rejection; a connection that
      // turns up afterwards has no owner, so release it.
      if (rejected) {
        opened.result.close()

        return
      }
      resolve(opened.result)
    }
    opened.onerror = () =>
      giveUp(opened.error || new Error('IndexedDB could not be opened'))
    opened.onblocked = () => giveUp(new Error('IndexedDB open was blocked'))
  })

  // Let a newer version (another tab, the WebView after an update) upgrade.
  db.onversionchange = () => db.close()

  // Every transact is ONE IDBTransaction, so a throw (or an abort) writes
  // nothing and overlapping read-modify-write cycles are serialised by the
  // database itself.
  function transact(storeNames, mode, fn) {
    const names = [...storeNames]
    try {
      names.forEach(checkStore)
    } catch (e) {
      return Promise.reject(e)
    }

    return new Promise((resolve, reject) => {
      let idbTx
      try {
        idbTx = db.transaction(names, mode)
      } catch (e) {
        reject(e)

        return
      }

      let result
      let settled = false
      let fnDone = false
      let closedEarly = false
      const fail = (e) => {
        if (!settled) {
          settled = true
          reject(e)
        }
      }

      // IndexedDB commits as soon as nothing is pending, e.g. while fn awaits
      // a timer. Success is only real if fn had finished by then.
      idbTx.oncomplete = () => {
        if (!fnDone) {
          closedEarly = true

          return
        }
        if (!settled) {
          settled = true
          resolve(result)
        }
      }
      idbTx.onabort = () =>
        fail(idbTx.error || new Error('IndexedDB transaction aborted'))
      idbTx.onerror = () =>
        fail(idbTx.error || new Error('IndexedDB transaction failed'))

      const stores = (store) => idbTx.objectStore(store)
      const tx = {
        get: (store, key) => request(stores(store).get(key)),
        put: (store, value) => request(stores(store).put(value)).then(() => {}),
        del: (store, key) => request(stores(store).delete(key)).then(() => {}),
        all: (store) => request(stores(store).getAll()),
        clear: (store) => request(stores(store).clear()).then(() => {}),
      }

      Promise.resolve()
        .then(() => fn(tx))
        .then(
          (value) => {
            result = value
            fnDone = true
            if (closedEarly) {
              fail(new Error('Transaction closed before fn finished'))
            }
          },
          (e) => {
            fnDone = true
            fail(e)
            try {
              idbTx.abort()
            } catch {
              // already finished
            }
          }
        )
    })
  }

  const one = (store, mode, op) =>
    transact([store], mode, (tx) => op(tx))

  return withKv({
    transact,
    get: (store, key) => one(store, 'readonly', (tx) => tx.get(store, key)),
    put: (store, value) => one(store, 'readwrite', (tx) => tx.put(store, value)),
    del: (store, key) => one(store, 'readwrite', (tx) => tx.del(store, key)),
    all: (store) => one(store, 'readonly', (tx) => tx.all(store)),
    clear: (store) => one(store, 'readwrite', (tx) => tx.clear(store)),
    close: () => db.close(),
  })
}
