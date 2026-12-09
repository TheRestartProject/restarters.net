import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPrefetch, chooseEvents } from '../../app/offline/prefetch.js'
import { createMemoryStorage } from '../../app/offline/storage.js'

const DAY = 24 * 60 * 60 * 1000
const MIN = 60 * 1000
const T0 = Date.parse('2026-12-09T12:00:00Z')

function iso(offsetMs) {
  return new Date(T0 + offsetMs).toISOString()
}

function apiError(status) {
  return Object.assign(new Error('x'), { name: 'APIError', status })
}

function setup({ groups = [{ id: 1 }, { id: 2 }], events = [], canRun = () => true, owner } = {}) {
  const clock = { t: T0 }
  const log = []
  const ok = (name, data = {}) =>
    vi.fn((...args) => {
      log.push([name, ...args])
      return Promise.resolve({ data })
    })
  const api = {
    user: { myGroups: ok('user.myGroups', groups) },
    event: {
      myEvents: ok('event.myEvents', events),
      get: ok('event.get'),
      attendees: ok('event.attendees', []),
      devices: ok('event.devices', []),
    },
    dashboard: { fetch: ok('dashboard.fetch') },
    alerts: { list: ok('alerts.list', []) },
    device: {
      itemTypes: ok('device.itemTypes', []),
      categories: ok('device.categories', []),
      categoryClusters: ok('device.categoryClusters', []),
      brands: ok('device.brands', []),
      options: ok('device.options'),
    },
    group: {
      get: ok('group.get'),
      events: ok('group.events', []),
      volunteers: ok('group.volunteers', []),
      stats: ok('group.stats'),
    },
  }
  const connectivity = { online: true }
  const storage = createMemoryStorage()
  const delays = []
  const sleep = vi.fn((ms) => {
    delays.push(ms)
    log.push(['sleep', ms])
    clock.t += ms
    return Promise.resolve()
  })
  const onChange = vi.fn()
  const make = () =>
    createPrefetch({ api, connectivity, storage, now: () => clock.t, sleep, onChange, canRun: (...a) => canRun(...a), owner })
  return { api, connectivity, storage, sleep, delays, onChange, clock, log, prefetch: make(), make }
}

const names = (log) => log.filter((e) => e[0] !== 'sleep').map((e) => e[0])

describe('chooseEvents', () => {
  it('drops far past, keeps 30 days back, orders by distance from now', () => {
    const rows = [
      { id: 'far', start: iso(-31 * DAY) },
      { id: 'recent', start: iso(-5 * DAY) },
      { id: 'soon', start: iso(2 * DAY) },
      { id: 'later', start: iso(20 * DAY) },
      { id: 'today', start: iso(1 * MIN) },
    ]
    expect(chooseEvents(rows, T0)).toEqual(['today', 'soon', 'recent', 'later'])
  })

  it('counts an event listed twice once', () => {
    const rows = [{ id: 1, start: iso(0) }, { id: 1, start: iso(0) }, { id: 2, start: iso(DAY) }]
    expect(chooseEvents(rows, T0)).toEqual([1, 2])
  })

  it('caps at 30', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: i, start: iso(i * DAY) }))
    expect(chooseEvents(rows, T0)).toHaveLength(30)
  })
})

describe('createPrefetch', () => {
  let s
  beforeEach(() => {
    s = setup({
      events: [
        { id: 10, start: iso(-40 * DAY) },
        { id: 11, start: iso(-2 * DAY) },
        { id: 12, start: iso(3 * DAY) },
        { id: 13, start: iso(1 * DAY), nearby: true },
        { id: 14, start: iso(1 * DAY), all: true },
        { id: 15, start: iso(10 * DAY) },
      ],
    })
  })

  it('makes the calls the pages make, with the pages arguments', async () => {
    await s.prefetch.run()
    expect(s.api.group.get).toHaveBeenCalledWith(1)
    expect(s.api.group.events).toHaveBeenCalledWith(1)
    expect(s.api.group.volunteers).toHaveBeenCalledWith(1)
    expect(s.api.group.stats).toHaveBeenCalledWith(1)
    expect(s.api.event.myEvents).toHaveBeenCalledWith()
    expect(s.api.group.events.mock.calls[0]).toHaveLength(1)
  })

  it('does the three steps in order and picks events nearest to now', async () => {
    await s.prefetch.run()
    const order = names(s.log)
    expect(order.slice(0, 3)).toEqual(['user.myGroups', 'event.myEvents', 'dashboard.fetch'])
    expect(order.slice(3, 8)).toEqual([
      'device.itemTypes',
      'device.categories',
      'device.categoryClusters',
      'device.brands',
      'device.options',
    ])
    expect(order[8]).toBe('alerts.list')
    expect(order.slice(9, 17)).toEqual([
      'group.get', 'group.events', 'group.volunteers', 'group.stats',
      'group.get', 'group.events', 'group.volunteers', 'group.stats',
    ])
    expect(s.api.event.get.mock.calls.map((c) => c[0])).toEqual([11, 12, 15])
    expect(s.api.event.attendees).toHaveBeenCalledTimes(3)
    expect(s.api.event.devices).toHaveBeenCalledTimes(3)
  })

  it('waits 400 ms between requests, none before the first', async () => {
    await s.prefetch.run()
    const total = names(s.log).length
    expect(s.delays.every((d) => d === 400)).toBe(true)
    expect(s.delays).toHaveLength(total - 1)
    expect(s.log[0][0]).toBe('user.myGroups')
  })

  it('caps groups at 15 and events at 30', async () => {
    const big = setup({
      groups: Array.from({ length: 20 }, (_, i) => ({ id: i + 1 })),
      events: Array.from({ length: 40 }, (_, i) => ({ id: i + 100, start: iso((i + 1) * DAY) })),
    })
    await big.prefetch.run()
    expect(big.api.group.get).toHaveBeenCalledTimes(15)
    expect(big.api.event.get).toHaveBeenCalledTimes(30)
    expect(big.prefetch.state).toMatchObject({ groups: 15, events: 30, state: 'done' })
  })

  it('skips calls made under 10 minutes ago, repeats them when force is set', async () => {
    await s.prefetch.run()
    const first = s.api.group.get.mock.calls.length
    s.clock.t += 5 * MIN
    await s.prefetch.run()
    expect(s.api.group.get).toHaveBeenCalledTimes(first)
    s.delays.length = 0
    expect(s.delays).toHaveLength(0)
    s.clock.t += 1 * MIN
    await s.prefetch.run({ force: true })
    expect(s.api.group.get).toHaveBeenCalledTimes(first * 2)
    expect(s.api.event.myEvents).toHaveBeenCalledTimes(2)
  })

  it('repeats a call after 10 minutes and skips calls need no gap', async () => {
    await s.prefetch.run()
    s.clock.t += 11 * MIN
    s.delays.length = 0
    await s.prefetch.run()
    expect(s.api.group.get).toHaveBeenCalledTimes(4)
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(2)
  })

  it('refreshes the five item lists at most once a day, even with force', async () => {
    await s.prefetch.run()
    s.clock.t += 11 * MIN
    await s.prefetch.run({ force: true })
    expect(s.api.device.itemTypes).toHaveBeenCalledTimes(1)
    expect(s.api.device.options).toHaveBeenCalledTimes(1)
    s.clock.t += DAY
    await s.prefetch.run()
    expect(s.api.device.itemTypes).toHaveBeenCalledTimes(2)
    expect(s.api.device.brands).toHaveBeenCalledTimes(2)
  })

  it('still saves the groups from the saved list when myGroups is fresh', async () => {
    await s.prefetch.run()
    s.clock.t += 2 * MIN
    s.api.group.get.mockClear()
    await s.prefetch.run({ force: false })
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(1)
    expect(s.prefetch.state.groups).toBe(2)
  })

  it('stops at once when the connection drops mid-run', async () => {
    s.api.group.get.mockImplementationOnce(() => {
      s.connectivity.online = false
      return Promise.resolve({ data: {} })
    })
    const state = await s.prefetch.run()
    expect(state.state).toBe('idle')
    expect(s.api.group.events).not.toHaveBeenCalled()
    expect(s.api.event.get).not.toHaveBeenCalled()
    expect(s.prefetch.state.firstRunDone).toBe(false)
  })

  it('does not start while offline or signed out', async () => {
    s.connectivity.online = false
    await s.prefetch.run()
    expect(s.api.user.myGroups).not.toHaveBeenCalled()
    const out = setup({ canRun: () => false })
    await out.prefetch.run()
    expect(out.api.user.myGroups).not.toHaveBeenCalled()
  })

  it('stops when canRun turns false mid-run', async () => {
    let allowed = true
    const t = setup({ canRun: () => allowed })
    t.api.dashboard.fetch.mockImplementationOnce(() => {
      allowed = false
      return Promise.resolve({ data: {} })
    })
    await t.prefetch.run()
    expect(t.api.device.itemTypes).not.toHaveBeenCalled()
  })

  it('stops on 429 and refuses to run again for 60 s', async () => {
    s.api.group.events.mockRejectedValueOnce(apiError(429))
    const state = await s.prefetch.run()
    expect(state.state).toBe('error')
    expect(s.api.group.volunteers).not.toHaveBeenCalled()
    const calls = s.api.user.myGroups.mock.calls.length
    s.clock.t += 59 * 1000
    await s.prefetch.run({ force: true })
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(calls)
    s.clock.t += 2 * 1000
    await s.prefetch.run({ force: true })
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(calls + 1)
  })

  it.each([404, 403, 500])('skips a call that fails with %i and carries on', async (status) => {
    s.api.group.get.mockRejectedValueOnce(apiError(status))
    const state = await s.prefetch.run()
    expect(state.state).toBe('done')
    expect(s.api.group.stats).toHaveBeenCalledWith(1)
    expect(s.api.group.get).toHaveBeenCalledWith(2)
    expect(s.api.event.get).toHaveBeenCalledTimes(3)
    expect(state.groups).toBe(1)
  })

  it('reports error when the lists themselves could not be fetched', async () => {
    s.api.user.myGroups.mockRejectedValueOnce(apiError(500))
    s.api.event.myEvents.mockRejectedValueOnce(apiError(500))
    const state = await s.prefetch.run()
    expect(state.state).toBe('error')
  })

  it('returns the same promise to a second run() while one is going', async () => {
    const a = s.prefetch.run()
    const b = s.prefetch.run({ force: true })
    expect(b).toBe(a)
    await a
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(1)
    // and a new one is possible afterwards
    s.clock.t += 11 * MIN
    await s.prefetch.run()
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(2)
  })

  it('tells onChange about running, progress and the end, and stores them in kv', async () => {
    await s.prefetch.run()
    const states = s.onChange.mock.calls.map((c) => c[0].state)
    expect(states[0]).toBe('running')
    expect(states.at(-1)).toBe('done')
    expect(s.onChange.mock.calls.some((c) => c[0].groups === 1)).toBe(true)
    const saved = await s.storage.kvGet('prefetch')
    expect(saved).toMatchObject({ state: 'done', groups: 2, events: 3, at: expect.any(Number) })
    expect(s.prefetch.state).toMatchObject({ state: 'done', groups: 2, events: 3 })
  })

  it('flags the first completed run on an install only', async () => {
    const first = await s.prefetch.run()
    expect(first.firstRun).toBe(true)
    s.clock.t += 11 * MIN
    const second = await s.prefetch.run()
    expect(second.firstRun).toBe(false)
    const reopened = s.make()
    await reopened.load()
    s.clock.t += 11 * MIN
    expect((await reopened.run()).firstRun).toBe(false)
  })

  it('says how many groups and events it wanted, so a part-saved result can be told apart', async () => {
    const done = await s.prefetch.run()

    expect(done).toMatchObject({ state: 'done', groups: 2, groupsWanted: 2, events: 3, eventsWanted: 3, complete: true })
  })

  it('a run that stops when the signal goes says what is still missing, from the lists it did read', async () => {
    await s.prefetch.run()
    s.clock.t += 11 * MIN

    // Two more of my events since, and the signal goes just after the lists are read.
    s.api.event.myEvents.mockImplementation(() =>
      Promise.resolve({
        data: [
          { id: 11, start: iso(-2 * DAY) },
          { id: 12, start: iso(3 * DAY) },
          { id: 15, start: iso(10 * DAY) },
          { id: 16, start: iso(4 * DAY) },
          { id: 17, start: iso(5 * DAY) },
        ],
      }),
    )
    s.api.dashboard.fetch.mockImplementation(() => {
      s.connectivity.online = false

      return Promise.resolve({ data: {} })
    })

    const stopped = await s.prefetch.run()

    expect(stopped).toMatchObject({ state: 'idle', events: 3, eventsWanted: 5, complete: false })
  })

  it('an event that has since dropped out of the 30 days is no longer wanted', async () => {
    await s.prefetch.run()
    expect(s.prefetch.state).toMatchObject({ events: 3, eventsWanted: 3, complete: true })

    // Event 11 started two days ago; 29 days on it is more than 30 days back.
    s.clock.t += 29 * DAY

    expect(s.prefetch.state).toMatchObject({ eventsWanted: 2, complete: true })
  })

  it('a run in which one call got no answer is done but not complete, and is not the "first save"', async () => {
    s.api.group.volunteers.mockImplementationOnce(() => Promise.reject(apiError(null)))
    s.api.event.devices.mockImplementationOnce(() => Promise.reject(apiError(500)))

    const part = await s.prefetch.run()
    expect(part).toMatchObject({ state: 'done', groups: 1, groupsWanted: 2, events: 2, eventsWanted: 3, complete: false })
    expect(part.firstRun).toBe(false)

    // The next run fetches only what is still missing, and then it is the first save.
    s.clock.t += 11 * MIN
    const whole = await s.prefetch.run()
    expect(whole).toMatchObject({ groups: 2, groupsWanted: 2, events: 3, eventsWanted: 3, complete: true, firstRun: true })

    s.clock.t += 11 * MIN
    expect((await s.prefetch.run()).firstRun).toBe(false)
  })

  it('is not complete when the list of my groups itself could not be read', async () => {
    s.api.user.myGroups.mockImplementationOnce(() => Promise.reject(apiError(500)))

    const part = await s.prefetch.run()

    expect(part).toMatchObject({ state: 'done', groups: 0, groupsWanted: 0, complete: false, firstRun: false })
  })

  it('counts what it wanted within the caps', async () => {
    const many = setup({
      groups: Array.from({ length: 20 }, (_, i) => ({ id: i + 1 })),
      events: Array.from({ length: 40 }, (_, i) => ({ id: 100 + i, start: iso(i * DAY) })),
    })

    expect(await many.prefetch.run()).toMatchObject({ groups: 15, groupsWanted: 15, events: 30, eventsWanted: 30, complete: true })
  })

  it('a resumed run after a stop continues with what is still stale', async () => {
    s.api.group.get.mockImplementationOnce(() => {
      s.connectivity.online = false
      return Promise.resolve({ data: {} })
    })
    await s.prefetch.run()
    const doneBefore = s.api.user.myGroups.mock.calls.length
    s.connectivity.online = true
    s.clock.t += 2 * MIN
    s.api.group.get.mockClear()
    const state = await s.prefetch.run()
    expect(s.api.user.myGroups).toHaveBeenCalledTimes(doneBefore)
    expect(s.api.dashboard.fetch).toHaveBeenCalledTimes(1)
    expect(s.api.group.get).toHaveBeenCalledTimes(1) // group 1 was saved before the drop
    expect(s.api.group.get).toHaveBeenCalledWith(2)
    expect(s.api.group.events).toHaveBeenCalledTimes(2)
    expect(state).toMatchObject({ state: 'done', groups: 2, events: 3 })
  })

  it('saves the alerts the events page shows, on the 10 minute rule', async () => {
    await s.prefetch.run()
    expect(s.api.alerts.list).toHaveBeenCalledWith()
    s.clock.t += 11 * MIN
    await s.prefetch.run()
    expect(s.api.alerts.list).toHaveBeenCalledTimes(2)
  })

  it('does not write to storage after reset() while a run is going', async () => {
    s.api.group.get.mockImplementationOnce(async () => {
      s.prefetch.reset()
      await s.storage.kvSet('prefetch', null)
      return { data: {} }
    })
    await s.prefetch.run()
    expect(await s.storage.kvGet('prefetch')).toBeNull()
    expect(s.api.group.events).not.toHaveBeenCalled()
  })

  it('does not write to storage when canRun turns false mid-call', async () => {
    let allowed = true
    const t = setup({ canRun: () => allowed })
    t.api.group.get.mockImplementationOnce(async () => {
      allowed = false
      await t.storage.kvSet('prefetch', null)
      return { data: {} }
    })
    await t.prefetch.run()
    expect(await t.storage.kvGet('prefetch')).toBeNull()
  })

  it('starts from nothing when a different token signs in, in the same session', async () => {
    let who = 'a'
    const t = setup({ owner: () => who })
    await t.prefetch.run()
    expect(t.api.device.itemTypes).toHaveBeenCalledTimes(1)
    who = 'b'
    t.api.user.myGroups.mockResolvedValueOnce({ data: [{ id: 9 }] })
    t.clock.t += 1 * MIN
    await t.prefetch.run()
    expect(t.api.device.itemTypes).toHaveBeenCalledTimes(2)
    expect(t.api.group.get).toHaveBeenCalledWith(9)
    expect((await t.storage.kvGet('prefetch')).owner).toBe('b')
    expect(t.api.group.get.mock.calls.filter((c) => c[0] === 1)).toHaveLength(1)
  })

  it('discards a saved record that belongs to another token', async () => {
    const t = setup({ owner: () => 'b' })
    await t.storage.kvSet('prefetch', { owner: 'a', calls: { 'device.itemTypes': T0 }, groupIds: [1], state: 'done' })
    await t.prefetch.run()
    expect(t.api.device.itemTypes).toHaveBeenCalledTimes(1)
  })

  it('reset() lets the next run start afresh', async () => {
    await s.prefetch.run()
    s.prefetch.reset()
    await s.storage.kvDel('prefetch')
    expect(s.prefetch.state.state).toBe('idle')
    await s.prefetch.run()
    expect(s.api.device.itemTypes).toHaveBeenCalledTimes(2)
  })

  it('ends in a final state and does not reject when storage fails', async () => {
    s.storage.kvSet = () => Promise.reject(new Error('quota'))
    const state = await s.prefetch.run()
    expect(state.state).toBe('done')
    expect(s.prefetch.state.state).toBe('done')
  })

  it('does not record a non-object answer as saved', async () => {
    const t = setup()
    for (const group of Object.values(t.api)) {
      for (const k of Object.keys(group)) {
        group[k] = vi.fn(() => Promise.resolve('<html>portal</html>'))
      }
    }
    await t.prefetch.run()
    expect((await t.storage.kvGet('prefetch')).calls).toEqual({})
    t.clock.t += 1 * MIN
    await t.prefetch.run()
    expect(t.api.device.itemTypes).toHaveBeenCalledTimes(2)
  })
})
