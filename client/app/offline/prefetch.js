// Saves the groups and events a host is likely to need, so the app works in a
// hall with no signal without every page having been visited first. It only
// makes the same API calls the pages make: the read cache (apiCache) stores
// whatever they return, so the arguments here must match the pages exactly or
// the page would look under a different key and find nothing.
//   group page:  group.get(id), group.stats(id), group.events(id), group.volunteers(id)
//   event page:  event.get(id), event.attendees(id), event.devices(id)
//   event list:  event.myEvents(), dashboard.fetch()
//   item form:   device.itemTypes(), categories(), categoryClusters(), brands(), options()

import { isNoResponse } from './errors.js'

const KV_KEY = 'prefetch'
const GAP_MS = 400
const FRESH_MS = 10 * 60 * 1000
const DAILY_MS = 24 * 60 * 60 * 1000
const PAUSE_MS = 60 * 1000
const PAST_WINDOW_MS = 30 * DAILY_MS
export const MAX_GROUPS = 15
export const MAX_EVENTS = 30

// Thrown to unwind a run that must end at once (offline, signed out, rate limited).
class StopRun extends Error {}

function emptyRecord(owner = null) {
  return {
    owner,
    at: null,
    groups: 0,
    events: 0,
    state: 'idle',
    calls: {},
    groupIds: [],
    mine: [],
    firstRunDone: false,
  }
}

export function createPrefetch({
  api,   connectivity,
  storage,
  now,
  sleep,
  onChange = () => {},
  canRun = () => true,
  owner = () => 'guest',
}) {
  let record = emptyRecord(owner())
  let loaded = false
  let current = null
  let pausedUntil = 0
  let firstRun = false
  // Bumped by reset(): a run that started before it must not touch the record or kv.
  let generation = 0

  // What is saved belongs to the token that saved it; another token starts from nothing.
  function ensureOwner() {
    const who = owner()
    if (record.owner !== who) {
      record = emptyRecord(who)
    }
  }

  async function load() {
    if (loaded) {
      return
    }
    loaded = true
    const gen = generation
    let saved = null
    try {
      saved = await storage.kvGet(KV_KEY)
    } catch {
      // Unreadable storage: start from nothing.
    }
    if (gen !== generation) {
      return
    }
    if (saved && typeof saved === 'object') {
      record = { ...emptyRecord(), ...saved, calls: { ...(saved.calls || {}) } }
      // A run cannot still be going after a restart.
      if (record.state === 'running') {
        record.state = 'idle'
      }
    }
    ensureOwner()
  }

  // Called when the user signs out (the wipe clears kv itself).
  function reset() {
    generation++
    loaded = false
    current = null
    pausedUntil = 0
    firstRun = false
    record = emptyRecord(owner())
    notify()
  }

  // How many groups and events there are to save, worked out from the two
  // lists as last read. Not a stored figure: a run that stops when the signal
  // goes, after reading the lists, must still say what is missing.
  function wanted() {
    return {
      groups: Math.min(record.groupIds.length, MAX_GROUPS),
      events: chooseEvents(record.mine, now()).length,
    }
  }

  // Everything wanted is saved: both lists were read, and every group and
  // event on them. A run can end "done" with one call unanswered; the screens
  // must be able to say so.
  function isComplete() {
    const want = wanted()
    const listed = ['user.myGroups', 'event.myEvents'].every((name) => typeof record.calls[name] === 'number')

    return listed && record.groups >= want.groups && record.events >= want.events
  }

  function snapshot() {
    const want = wanted()

    return {
      at: record.at,
      groups: record.groups,
      events: record.events,
      groupsWanted: want.groups,
      eventsWanted: want.events,
      complete: isComplete(),
      state: record.state,
      firstRunDone: record.firstRunDone,
      firstRun,
    }
  }

  function notify() {
    try {
      onChange(snapshot())
    } catch {
      // A broken listener must not stop the run.
    }
  }

  async function save(gen = generation) {
    if (gen !== generation || !canRun()) {
      return
    }
    try {
      await storage.kvSet(KV_KEY, record)
    } catch {
      // A full disk must not leave the run looking unfinished.
    }
    if (gen === generation) {
      notify()
    }
  }

  function mustStop() {
    return !connectivity.online || !canRun()
  }

  function isFresh(name, maxAge, force) {
    const last = record.calls[name]
    if (typeof last !== 'number') {
      return false
    }
    const age = now() - last
    return age >= 0 && age < maxAge && (maxAge === DAILY_MS || !force)
  }

  function startRun(force, gen) {
    let requested = false

    // One call: skipped when saved recently, otherwise made after the gap.
    // Returns { data } on success, { skipped: true } or { failed: true }.
    async function call(name, fn, maxAge = FRESH_MS) {
      const stale = () => gen !== generation || !canRun()
      if (mustStop() || stale()) {
        throw new StopRun()
      }
      if (isFresh(name, maxAge, force)) {
        return { skipped: true }
      }
      if (requested) {
        await sleep(GAP_MS)
        if (mustStop()) {
          throw new StopRun()
        }
      }
      requested = true
      try {
        const data = await fn()
        if (stale()) {
          throw new StopRun()
        }
        // A page that is not JSON (a captive portal) is not a saved copy.
        if (data === null || typeof data !== 'object') {
          return { failed: true }
        }
        record.calls[name] = now()
        await save(gen)
        return { data }
      } catch (error) {
        if (error instanceof StopRun || stale()) {
          throw error instanceof StopRun ? error : new StopRun()
        }
        if (error?.status === 429) {
          pausedUntil = now() + PAUSE_MS
          throw Object.assign(new StopRun(), { rateLimited: true })
        }
        // 403, 404, 500, no answer: this one is skipped and stays stale.
        return { failed: true, noResponse: isNoResponse(error) }
      }
    }

    const has = (names) => names.every((n) => typeof record.calls[n] === 'number')
    const groupNames = (id) => [`group.get:${id}`, `group.events:${id}`, `group.volunteers:${id}`, `group.stats:${id}`]
    const eventNames = (id) => [`event.get:${id}`, `event.attendees:${id}`, `event.devices:${id}`]

    async function body() {
      let failedTop = 0

      // Step 1: the lists everything else hangs from.
      const groupsRes = await call('user.myGroups', () => api.user.myGroups())
      if (groupsRes.data) {
        const rows = Array.isArray(groupsRes.data.data) ? groupsRes.data.data : []
        record.groupIds = rows.map((g) => g.id).filter((id) => id !== undefined && id !== null)
      } else if (groupsRes.failed) {
        failedTop++
      }

      const eventsRes = await call('event.myEvents', () => api.event.myEvents())
      if (eventsRes.data) {
        const rows = Array.isArray(eventsRes.data.data) ? eventsRes.data.data : []
        record.mine = rows
          .filter((e) => e && !e.nearby && !e.all && e.start)
          .map((e) => ({ id: e.id, start: e.start }))
      } else if (eventsRes.failed) {
        failedTop++
      }

      if ((await call('dashboard.fetch', () => api.dashboard.fetch())).failed) {
        failedTop++
      }

      const lists = [
        ['device.itemTypes', () => api.device.itemTypes()],
        ['device.categories', () => api.device.categories()],
        ['device.categoryClusters', () => api.device.categoryClusters()],
        ['device.brands', () => api.device.brands()],
        ['device.options', () => api.device.options()],
      ]
      for (const [name, fn] of lists) {
        await call(name, fn, DAILY_MS)
      }

      // The events page shows these; they change, so the short rule applies.
      await call('alerts.list', () => api.alerts.list())

      // Step 2: my groups.
      record.groups = record.groupIds.filter((id) => has(groupNames(id))).length
      await save(gen)
      for (const id of record.groupIds.slice(0, MAX_GROUPS)) {
        await call(`group.get:${id}`, () => api.group.get(id))
        await call(`group.events:${id}`, () => api.group.events(id))
        await call(`group.volunteers:${id}`, () => api.group.volunteers(id))
        await call(`group.stats:${id}`, () => api.group.stats(id))
        record.groups = record.groupIds.slice(0, MAX_GROUPS).filter((g) => has(groupNames(g))).length
        await save(gen)
      }

      // Step 3: my events, nearest to now first.
      const chosen = chooseEvents(record.mine, now())
      record.events = chosen.filter((e) => has(eventNames(e))).length
      await save(gen)
      for (const id of chosen) {
        await call(`event.get:${id}`, () => api.event.get(id))
        await call(`event.attendees:${id}`, () => api.event.attendees(id))
        await call(`event.devices:${id}`, () => api.event.devices(id))
        record.events = chosen.filter((e) => has(eventNames(e))).length
        await save(gen)
      }

      return failedTop < 2
    }

    return body
  }

  async function execute(force) {
    await load()
    const gen = generation
    ensureOwner()
    record.state = 'running'
    firstRun = false
    await save(gen)
    let outcome
    try {
      const ok = await startRun(force, gen)()
      outcome = ok ? 'done' : 'error'
    } catch (error) {
      if (error instanceof StopRun) {
        outcome = error.rateLimited ? 'error' : 'idle'
      } else {
        outcome = 'error'
      }
    }
    if (gen !== generation) {
      return snapshot()
    }
    record.state = outcome
    if (outcome === 'done') {
      record.at = now()
      // "Your groups and events are saved" is only said once they all are.
      if (!record.firstRunDone && isComplete()) {
        record.firstRunDone = true
        firstRun = true
      }
    }
    await save(gen)
    return snapshot()
  }

  function run({ force = false } = {}) {
    if (current) {
      return current
    }
    if (now() < pausedUntil || mustStop()) {
      return Promise.resolve(snapshot())
    }
    const started = execute(force).finally(() => {
      if (current === started) {
        current = null
      }
    })
    current = started
    return started
  }

  return {
    run,
    load,
    reset,
    get state() {
      return snapshot()
    },
  }
}

/** Ids of my events worth saving: none tagged nearby/all, from 30 days ago on, nearest to now first, capped. */
export function chooseEvents(rows, nowMs) {
  const since = nowMs - PAST_WINDOW_MS
  return rows
    .map((e) => ({ id: e.id, t: new Date(e.start).getTime() }))
    .filter((e) => Number.isFinite(e.t) && e.t >= since)
    .sort((a, b) => Math.abs(a.t - nowMs) - Math.abs(b.t - nowMs))
    .filter((e, i, all) => all.findIndex((o) => o.id === e.id) === i)
    .slice(0, MAX_EVENTS)
    .map((e) => e.id)
}
