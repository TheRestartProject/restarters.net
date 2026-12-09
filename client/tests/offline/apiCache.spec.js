import { describe, expect, it } from 'vitest'
import { createApiCache } from '../../app/offline/apiCache.js'
import { createMemoryStorage } from '../../app/offline/storage.js'

function setup({ owner = 'tok1', time = 1_000_000 } = {}) {
  const storage = createMemoryStorage()
  const state = { owner, time }
  const cache = createApiCache({
    storage,
    owner: () => state.owner,
    now: () => state.time,
  })

  return { storage, cache, state }
}

const DAY = 24 * 60 * 60 * 1000

describe('isCacheable', () => {
  const { cache } = setup()

  const allowed = [
    '/api/v2/groups',
    '/api/v2/groups/4',
    '/api/v2/events/41',
    '/api/v2/events/41/groups',
    '/api/v2/devices/options',
    '/api/v2/users/me/groups',
    '/api/v2/users/me',
    '/api/v2/users/me/notificationsettings',
    '/api/homepage_data',
    '/api/timezones',
    '/api/v2/groups?page=2',
  ]
  const denied = [
    '/api/v2/session',
    '/api/v2/session?x=1',
    '/api/v2/auth/login',
    '/api/v2/maps/geocode',
    '/api/v2/users/me/notifications',
    '/api/v2/users/me/notifications/3',
    '/api/v2/devices',
    '/api/v2/devices?q=kettle',
    '/api/v2/users',
    '/api/v2/moderate/groups',
    '/api/v2/groups/4/audits',
    '/api/v2/events/41/audits',
    '/api/v2/events/41/devices',
    '/api/users/3/notifications',
    '/api/other',
    '/something',
  ]

  it.each(allowed)('allows GET %s', (path) => {
    expect(cache.isCacheable('GET', path)).toBe(true)
  })

  it.each(denied)('denies GET %s', (path) => {
    expect(cache.isCacheable('GET', path)).toBe(false)
  })

  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('denies %s', (method) => {
    expect(cache.isCacheable(method, '/api/v2/groups')).toBe(false)
  })
})

describe('key', () => {
  it('sorts params and leaves the locale out', () => {
    const { cache } = setup()

    expect(cache.key('/api/v2/groups', { b: 2, a: 1, locale: 'fr' })).toBe(
      'tok1|/api/v2/groups?a=1&b=2'
    )
    expect(cache.key('/api/v2/groups', { a: 1, b: 2 })).toBe(
      cache.key('/api/v2/groups', { b: 2, a: 1, locale: 'en' })
    )
    expect(cache.key('/api/v2/groups')).toBe('tok1|/api/v2/groups')
  })
})

describe('read and write', () => {
  it('round-trips a body with its saved time', async () => {
    const { cache } = setup()

    expect(await cache.write('/api/v2/groups', {}, { data: [1] })).toBe(true)
    expect(await cache.read('/api/v2/groups', {})).toEqual({
      body: { data: [1] },
      savedAt: 1_000_000,
    })
  })

  it('returns null when nothing is saved', async () => {
    const { cache } = setup()
    expect(await cache.read('/api/v2/groups', {})).toBeNull()
  })

  it('returns a fresh object each time', async () => {
    const { cache } = setup()
    await cache.write('/api/v2/groups', {}, { data: [1] })

    const first = await cache.read('/api/v2/groups', {})
    first.body.data.push(2)

    const second = await cache.read('/api/v2/groups', {})
    expect(second).not.toBe(first)
    expect(second.body.data).toEqual([1])
  })

  it('ignores strings, null and non-objects', async () => {
    const { cache, storage } = setup()

    expect(await cache.write('/api/v2/groups', {}, '<html>portal</html>')).toBe(false)
    expect(await cache.write('/api/v2/groups', {}, null)).toBe(false)
    expect(await cache.write('/api/v2/groups', {}, 5)).toBe(false)
    expect(await storage.all('cache')).toEqual([])
  })

  it('a string never replaces a good copy', async () => {
    const { cache } = setup()
    await cache.write('/api/v2/groups', {}, { data: [1] })
    await cache.write('/api/v2/groups', {}, '<html>portal</html>')

    expect((await cache.read('/api/v2/groups', {})).body).toEqual({ data: [1] })
  })

  it('does not store a body over 5 MB', async () => {
    const { cache } = setup()
    const big = { blob: 'x'.repeat(5 * 1024 * 1024 + 1) }

    expect(await cache.write('/api/v2/groups', {}, big)).toBe(false)
    expect(await cache.read('/api/v2/groups', {})).toBeNull()
  })

  it('keeps owners apart', async () => {
    const { cache, state } = setup()
    await cache.write('/api/v2/groups', {}, { data: ['mine'] })

    state.owner = 'tok2'
    expect(await cache.read('/api/v2/groups', {})).toBeNull()

    await cache.write('/api/v2/groups', {}, { data: ['theirs'] })
    state.owner = 'tok1'
    expect((await cache.read('/api/v2/groups', {})).body).toEqual({ data: ['mine'] })
  })

  it('serves one locale copy for every locale', async () => {
    const { cache } = setup()
    await cache.write('/api/v2/groups', { locale: 'en' }, { data: [1] })

    expect((await cache.read('/api/v2/groups', { locale: 'fr' })).body).toEqual({
      data: [1],
    })
  })
})

describe('owner captured at request time', () => {
  it('does not store an answer when the owner changed since the request started', async () => {
    const { cache, state } = setup({ owner: 'A' })
    const started = cache.owner()

    state.owner = 'B'
    const saved = await cache.write('/api/v2/users/me', undefined, { secret: 'A-data' }, started)

    expect(saved).toBe(false)
    expect(await cache.read('/api/v2/users/me')).toBeNull()
  })

  it('stores under the captured owner when it is still current', async () => {
    const { cache } = setup({ owner: 'A' })

    expect(await cache.write('/api/v2/x', undefined, { a: 1 }, 'A')).toBe(true)
    expect((await cache.read('/api/v2/x')).body).toEqual({ a: 1 })
  })
})

describe('key with object-valued params', () => {
  it('keeps requests that differ only inside a nested object apart', () => {
    const { cache } = setup()

    expect(cache.key('/api/v2/x', { f: { a: 1 } })).not.toBe(
      cache.key('/api/v2/x', { f: { a: 2 } })
    )
  })
})

describe('prune and wipe', () => {
  it('prune removes entries older than 60 days and keeps newer ones', async () => {
    const { cache, state } = setup({ time: 100 * DAY })
    await cache.write('/api/v2/old', {}, { a: 1 })

    state.time = 100 * DAY + 61 * DAY
    await cache.write('/api/v2/new', {}, { a: 2 })
    state.time = 100 * DAY + 62 * DAY

    await cache.prune()

    expect(await cache.read('/api/v2/old', {})).toBeNull()
    expect(await cache.read('/api/v2/new', {})).not.toBeNull()
  })

  it('prune keeps an entry just under 60 days old', async () => {
    const { cache, state } = setup({ time: 100 * DAY })
    await cache.write('/api/v2/a', {}, { a: 1 })
    state.time = 100 * DAY + 59 * DAY

    await cache.prune()

    expect(await cache.read('/api/v2/a', {})).not.toBeNull()
  })

  it('wipe clears every owner', async () => {
    const { cache, state, storage } = setup()
    await cache.write('/api/v2/a', {}, { a: 1 })
    state.owner = 'tok2'
    await cache.write('/api/v2/a', {}, { a: 1 })

    await cache.wipe()

    expect(await storage.all('cache')).toEqual([])
  })
})
