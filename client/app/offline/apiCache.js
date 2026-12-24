// Saved copies of read-only API answers, so a screen the person has opened
// before can still be shown with no signal. Each copy belongs to one sign-in
// (the token id), so two people sharing a phone never see each other's data.
const MAX_BODY_CHARS = 5 * 1024 * 1024
const MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000

const EXTRA_ALLOWED = new Set(['/api/homepage_data', '/api/timezones'])

// Answers that must always be live, or that another module owns.
const DENY_EXACT = new Set(['/api/v2/devices', '/api/v2/users'])
const DENY_PREFIXES = [
  '/api/v2/session',
  '/api/v2/auth',
  '/api/v2/maps',
  '/api/v2/users/me/notifications',
  '/api/v2/moderate',
]
// The device waiting list for an event is owned by the device outbox.
const EVENT_DEVICES = /^\/api\/v2\/events\/[^/]+\/devices$/

function stripQuery(path) {
  const at = path.indexOf('?')

  return at === -1 ? path : path.slice(0, at)
}

function hasPrefix(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`)
}

export function createApiCache({ storage, owner, now = () => Date.now() }) {
  function key(path, params, forOwner = owner()) {
    const search = new URLSearchParams()
    const names = Object.keys(params || {})
      .filter((name) => name !== 'locale')
      // By character code, never by language: the order is part of the key of the saved copy.
      .sort((a, b) => (a < b ? -1 : 1))

    for (const name of names) {
      const value = params[name]

      if (value === undefined || value === null) {
        continue
      }

      for (const item of Array.isArray(value) ? value : [value]) {
        // A plain object would otherwise become '[object Object]' and make
        // different requests share one saved copy.
        search.append(
          name,
          item !== null && typeof item === 'object' ? JSON.stringify(item) : String(item)
        )
      }
    }

    const query = search.toString()

    return `${forOwner}|${path}${query ? `?${query}` : ''}`
  }

  function isCacheable(method, path) {
    if (String(method).toUpperCase() !== 'GET' || typeof path !== 'string') {
      return false
    }

    const bare = stripQuery(path)

    if (!bare.startsWith('/api/v2/') && !EXTRA_ALLOWED.has(bare)) {
      return false
    }

    if (
      DENY_EXACT.has(bare) ||
      bare.endsWith('/audits') ||
      EVENT_DEVICES.test(bare) ||
      DENY_PREFIXES.some((prefix) => hasPrefix(bare, prefix))
    ) {
      return false
    }

    return true
  }

  async function read(path, params) {
    const record = await storage.get('cache', key(path, params))

    if (!record || record.owner !== owner()) {
      return null
    }

    return { body: record.body, savedAt: record.savedAt }
  }

  // requestOwner is who was signed in when the request started. A slow answer
  // can arrive after a sign-out and a different sign-in on the same phone; it
  // must not be saved under (or served to) the new person.
  async function write(path, params, body, requestOwner = owner()) {
    if (requestOwner !== owner()) {
      return false
    }

    // A string is a captive portal's page, not an answer: never keep it, and
    // never let it replace a good copy.
    if (body === null || typeof body !== 'object') {
      return false
    }

    const json = JSON.stringify(body)

    if (json.length > MAX_BODY_CHARS) {
      return false
    }

    await storage.put('cache', {
      key: key(path, params, requestOwner),
      owner: requestOwner,
      path,
      savedAt: now(),
      body,
    })

    return true
  }

  async function wipe() {
    await storage.clear('cache')
  }

  async function prune() {
    const cutoff = now() - MAX_AGE_MS

    for (const record of await storage.all('cache')) {
      if (record.savedAt < cutoff) {
        await storage.del('cache', record.key)
      }
    }
  }

  return { key, owner, read, write, wipe, prune, isCacheable }
}
