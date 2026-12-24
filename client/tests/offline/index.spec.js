import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOffline } from '../../app/offline/index.js'
import { setOffline } from '../../app/offline/runtime.js'
import { createMemoryStorage } from '../../app/offline/storage.js'
import { bootSession } from '../../app/offline/sessionBoot.js'
import { loadSession, saveSession } from '../../app/offline/sessionCache.js'
import { useOfflineStore } from '../../app/stores/offline.js'
import { useToastStore } from '../../app/stores/toast.js'
import { CATEGORIES, serverRow } from './outboxHarness.js'
import { PAYLOAD } from './syncHarness.js'

const NO_SIGNAL = Object.assign(new TypeError('Failed to fetch'))
const OPTIONS = { data: { barriers: [], spare_parts: [], next_steps: [] } }

// The real modules over memory storage; only the requests, the translator and
// the platform are faked.
function build({ token = '12|secret', user = { id: 7 }, signal = false, eventsStore = undefined, answers = {} } = {}) {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const auth = { token }
  const session = {
    user,
    restore: vi.fn(function restore(data) {
      this.user = data.user
    }),
  }
  const server = { devices: [serverRow(100)], next: 101 }
  const link = { up: signal }

  const rawApi = {
    device: {
      create: vi.fn(async function create(body) {
        const device = serverRow(server.next++, { client_uuid: body.client_uuid, eventid: body.eventid, brand: body.brand })
        server.devices.push(device)
        server.timeout = this.requestTimeout

        return { id: device.id, device, stats: { fixed_devices: 1 } }
      }),
      update: vi.fn(),
      del: vi.fn(),
      deleteImage: vi.fn(),
      $post: vi.fn(async () => ({ data: { image_url: '/x.jpg' } })),
    },
    event: {
      devices: vi.fn(async () => ({ data: server.devices.map((d) => ({ ...d })) })),
      get: vi.fn(async () => ({ data: { id: 5, title: 'Hall repair cafe' } })),
    },
    session: { fetch: vi.fn(async () => ({ data: { user: { id: 7 }, config: {}, flags: {} } })) },
  }
  const asked = []
  const quiet = new Proxy({}, {
    get: (_, group) =>
      new Proxy({}, {
        get: (__, name) => async (...args) => {
          asked.push(`${group}.${name}`)
          const answer = answers[`${group}.${name}`]

          return answer ? answer(...args) : { data: [] }
        },
      }),
  })
  const devicesStore = { categories: { data: CATEGORIES }, refreshEvent: vi.fn(async () => {}) }
  const request = vi.fn(async () => {
    if (!link.up) {
      throw NO_SIGNAL
    }

    return OPTIONS
  })
  const t = (key, named, n) => `${key}|${JSON.stringify(named ?? {})}|${n ?? ''}`
  const offlineStore = useOfflineStore()
  const toast = useToastStore()
  const services = createOffline({
    storage,
    api: quiet,
    rawApi,
    config: { base: 'http://api.test' },
    auth,
    session,
    offlineStore,
    devicesStore,
    eventsStore,
    toast,
    t,
    timers: { sleep: async () => {} },
    native: {
      ofetch: request,
      locks: null,
      isVisible: () => true,
      prepare: async () => ({ bytes: new ArrayBuffer(8), type: 'image/jpeg', size: 8 }),
      createUpload: async (blob, options) => ({ url: 'http://api.test/api/tus/keyabc', start: () => options.onSuccess() }),
    },
  })

  setOffline(services)

  return { asked, services, storage, auth, session, rawApi, server, link, request, devicesStore, offlineStore, toast }
}

let current = null

afterEach(() => {
  current?.services.stop()
  current = null
  setOffline(null)
})

// The connection comes back and the probe has seen it.
async function comesBack(s) {
  s.link.up = true
  s.services.connectivity.hint()
  await vi.waitFor(() => expect(s.offlineStore.online).toBe(true))
}

async function started(options) {
  current = build(options)
  await current.services.start()

  return current
}

describe('the services object', () => {
  it('has everything the rest of the app asks for', async () => {
    const s = await started()
    const sv = s.services

    for (const name of ['storage', 'connectivity', 'cache', 'outbox', 'photos', 'sync', 'prefetch']) {
      expect(sv[name], name).toBeTruthy()
    }
    expect(sv.owner()).toBe('12')
    expect(sv.userId()).toBe(7)
    expect(sv.confirmedUserId).toBeNull()
    expect(sv.sessionPending).toBe(false)
    expect(s.offlineStore.enabled).toBe(true)
  })

  it('the owner is "guest" with no token, and the user is null with no session', async () => {
    const s = await started({ token: null, user: null })

    expect(s.services.owner()).toBe('guest')
    expect(s.services.userId()).toBeNull()
  })

  it('tells the offline store what the page was served from', async () => {
    const s = await started()

    s.services.noteServedFromCache('/api/v2/groups/1', 500)
    s.services.noteNotSaved('/api/v2/groups/2')

    expect(s.offlineStore.servedFromCache).toEqual({ savedAt: 500 })
    expect(s.offlineStore.notSaved).toBe(true)
  })
})

describe('the connection', () => {
  it('probes the options endpoint with no retry and a 5 s limit, outside BaseAPI', async () => {
    const s = await started()

    await vi.waitFor(() => expect(s.request).toHaveBeenCalled())
    expect(s.request.mock.calls[0]).toEqual([
      '/api/v2/devices/options',
      { baseURL: 'http://api.test', retry: 0, timeout: 5000 },
    ])
  })

  it('is offline when nothing answers, and the store knows', async () => {
    const s = await started()

    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    expect(s.services.connectivity.online).toBe(false)
  })

  it('a page where the options should be (a captive portal) does not count as online', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    s.link.up = true
    s.request.mockResolvedValue('<html>sign in</html>')

    s.services.connectivity.hint()
    await vi.waitFor(() => expect(s.request.mock.calls.length).toBeGreaterThan(1))

    expect(s.offlineStore.online).toBe(false)
  })

  it('on coming back: confirms the session, then sends and saves groups and events', async () => {
    const s = await started({ signal: false })
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))

    s.link.up = true
    s.services.connectivity.hint()

    await vi.waitFor(() => expect(s.services.confirmedUserId).toBe(7))
    expect(s.offlineStore.online).toBe(true)
    expect((await loadSession(s.storage, '12')).user.id).toBe(7)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))
  })

  it('does not look for the session when it is already confirmed', async () => {
    const s = await started({ signal: false })
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    s.services.confirmSession(7)
    s.link.up = true

    s.services.connectivity.hint()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(true))

    expect(s.rawApi.session.fetch).not.toHaveBeenCalled()
  })
})

describe('sending', () => {
  it('sends nothing until a live answer has confirmed the person', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    await s.services.outbox.addCreate(5, PAYLOAD)

    await s.services.sync.flush()

    expect(s.rawApi.device.create).not.toHaveBeenCalled()
  })

  it('never sends another person\'s items, even when someone is confirmed', async () => {
    const s = await started({ signal: true })
    await s.services.outbox.addCreate(5, PAYLOAD)
    s.session.user = { id: 8 }
    s.services.confirmSession(8)

    await s.services.sync.flush()

    expect(s.rawApi.device.create).not.toHaveBeenCalled()
    expect(s.offlineStore.otherUsers).toBe(true)
  })

  it('send now with no signal sends nothing and leaves the item never-sent; the signal coming back sends it', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    s.services.confirmSession(7)
    await s.services.outbox.addCreate(5, PAYLOAD)

    await s.offlineStore.sendNow()

    expect(s.rawApi.device.create).not.toHaveBeenCalled()
    expect(await s.services.outbox.ops({ mine: true })).toMatchObject([{ mayBeOnServer: false, attempts: 0 }])

    await comesBack(s)
    await vi.waitFor(() => expect(s.rawApi.device.create).toHaveBeenCalledTimes(1))
  })

  it('end to end: no signal, add, edit, signal returns, one create goes out with the edit', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    await s.services.outbox.saveServerList(5, [serverRow(100)])

    // Add, with no signal and nobody confirmed: kept on the phone.
    const added = await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5 })
    expect(added).toMatchObject({ queued: true, stats: null })
    expect(added.id).toBeLessThan(0)
    expect(s.offlineStore.waiting).toBe(1)
    expect(s.toast.toasts.map((x) => x.message)).toEqual(['client.offline.toast_saved|{"n":1}|1'])
    expect((await s.services.deviceApi.devices(5)).data.map((d) => d.id)).toEqual([100, added.id])

    // Edit it: the waiting item changes, it does not double.
    const edited = await s.services.deviceApi.update(added.id, { ...PAYLOAD, eventid: 5, brand: 'Beta' })
    expect(edited.device.brand).toBe('Beta')
    expect(s.offlineStore.waiting).toBe(1)
    expect(s.rawApi.device.create).not.toHaveBeenCalled()

    // The connection returns and the session is confirmed by a live answer.
    s.link.up = true
    s.services.connectivity.hint()

    await vi.waitFor(() => expect(s.rawApi.device.create).toHaveBeenCalledTimes(1))
    const sent = s.rawApi.device.create.mock.calls[0][0]
    expect(sent).toMatchObject({ eventid: 5, brand: 'Beta', item_type: 'Laptop' })
    expect(sent.client_uuid).toEqual(expect.any(String))
    expect(s.server.timeout).toBe(20000)

    await vi.waitFor(() => expect(s.devicesStore.refreshEvent).toHaveBeenCalledWith(5))
    const list = await s.services.outbox.readList(5)
    expect(list.devices.map((d) => d.id)).toEqual([100, 101])
    expect(list.devices.every((d) => d.sync === undefined)).toBe(true)
    expect(list.devices[1].brand).toBe('Beta')

    // Everything is sent: the bar says so, and the count message goes.
    await vi.waitFor(() => expect(s.offlineStore.waiting).toBe(0))
    expect(s.offlineStore.allSentAt).toBeTruthy()
    expect(s.toast.toasts.find((x) => x.key === 'offline-saved')).toBeUndefined()
    expect(s.rawApi.device.create).toHaveBeenCalledTimes(1)
  })

  it('sends a photo with its own id so a repeat is recognised', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    await s.services.outbox.saveServerList(5, [serverRow(100)])
    s.services.confirmSession(7)
    await comesBack(s)

    await s.services.deviceApi.addPhoto(5, 100, { name: 'a.jpg' })

    await vi.waitFor(() => expect(s.rawApi.device.$post).toHaveBeenCalled())
    expect(s.rawApi.device.$post).toHaveBeenCalledWith('/api/v2/devices/100/images', {
      upload_key: 'keyabc',
      client_uuid: expect.any(String),
    })
  })

  it('names the event in the list of waiting items from its saved page', async () => {
    const s = await started()
    await s.services.cache.write('/api/v2/events/5', undefined, { data: { id: 5, title: 'Hall repair cafe' } })
    await s.services.outbox.addCreate(5, PAYLOAD)

    await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5 })

    expect(s.offlineStore.items[0].eventName).toBe('Hall repair cafe')
  })

  it('names the event from the events store when no saved list or page has it', async () => {
    const eventsStore = { current: { data: { id: 5, title: 'Current event' } }, myEvents: { data: [{ id: 6, title: 'Mine' }] } }
    const s = await started({ eventsStore })
    await s.services.outbox.addCreate(5, PAYLOAD)
    await s.services.outbox.addCreate(6, PAYLOAD)
    await s.services.outbox.addCreate(7, PAYLOAD)

    await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5 })

    const names = Object.fromEntries(s.offlineStore.items.map((i) => [i.eventId, i.eventName]))
    expect(names).toEqual({ 5: 'Current event', 6: 'Mine', 7: undefined })
  })

  it('a problem from the sender shows on the store', async () => {
    const s = await started({ signal: true })
    await s.services.outbox.addCreate(5, PAYLOAD)
    s.rawApi.device.create.mockRejectedValue(Object.assign(new Error('x'), { name: 'APIError', status: 401, data: {} }))
    s.services.confirmSession(7)

    await s.services.sync.flush()

    await vi.waitFor(() => expect(s.offlineStore.needsSignIn).toBe(true))
  })
})

describe('an item refused after the wait', () => {
  it('reads the event again so the row says not sent', async () => {
    const s = await started({ signal: true })
    s.services.confirmSession(7)
    s.rawApi.device.create.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'APIError', status: 422, data: {} }))
    await s.services.outbox.addCreate(5, PAYLOAD)
    s.devicesStore.refreshEvent.mockClear()

    await s.services.sync.flush()

    await vi.waitFor(() => expect(s.offlineStore.failed).toBe(1))
    await vi.waitFor(() => expect(s.devicesStore.refreshEvent).toHaveBeenCalledWith(5))
  })
})

describe('what the screens read', () => {
  it('a photo kept for later counts in the same toast, in place', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    await s.services.outbox.saveServerList(5, [serverRow(100)])
    await s.services.deviceApi.update(100, { ...PAYLOAD, eventid: 5 })

    await s.services.deviceApi.addPhoto(5, 100, { name: 'a.jpg' })

    expect(s.toast.toasts.map((x) => x.message)).toEqual(['client.offline.toast_saved|{"n":1}|1'])
  })

  it('a save that went straight through shows no toast', async () => {
    const s = await started()
    await comesBack(s)
    s.services.confirmSession(7)

    await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5 })

    // The first background save of pages may announce itself; the item itself does not.
    expect(s.toast.toasts.filter((x) => !x.message.includes('first_save'))).toEqual([])
  })

  it('a save that went straight through shows no toast even while another item waits', async () => {
    const s = await started()
    await comesBack(s)
    s.services.confirmSession(7)
    const failing = Object.assign(new Error('Server error'), { status: 503, data: null })
    s.rawApi.device.create.mockRejectedValueOnce(failing)

    await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5 })
    const first = s.toast.toasts.find((x) => x.key === 'offline-saved')
    expect(first).toBeTruthy()
    s.toast.dismiss(first.id)

    const second = await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5, brand: 'Beta' })

    // The count is refreshed after the answer is in.
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(second.queued).toBeUndefined()
    expect(s.toast.toasts.find((x) => x.key === 'offline-saved')).toBeUndefined()
  })

  it('its own messages hide by themselves: the status bar goes on saying the same thing', async () => {
    const s = await started()
    const upsert = vi.spyOn(s.toast, 'upsert')
    const success = vi.spyOn(s.toast, 'success')
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))

    await s.services.deviceApi.create({ ...PAYLOAD, eventid: 5 })
    expect(upsert).toHaveBeenLastCalledWith('offline-saved', 'client.offline.toast_saved|{"n":1}|1', 'info', {
      autoHide: 6000,
    })

    await comesBack(s)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))
    expect(success).toHaveBeenCalledWith('client.offline.first_save|{}|', { autoHide: 6000 })
  })

  it('tells the screens how many groups and events were wanted, and whether all were saved', async () => {
    const s = await started()
    await comesBack(s)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))

    const shown = s.offlineStore.prefetch
    expect(shown).toMatchObject({ groupsWanted: shown.groups, eventsWanted: shown.events, complete: true })
  })

  it('says once when a save ends with something missing, and where to try again', async () => {
    let lose = true
    const s = await started({
      answers: {
        'user.myGroups': async () => ({ data: [{ id: 1 }] }),
        'group.stats': async () => {
          if (lose) {
            throw NO_SIGNAL
          }

          return { data: {} }
        },
      },
    })
    const said = (key) => s.toast.toasts.filter((x) => x.message.startsWith(`client.offline.${key}|`))
    const push = vi.spyOn(s.toast, 'push')

    await comesBack(s)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))
    expect(s.offlineStore.prefetch).toMatchObject({ groups: 0, groupsWanted: 1, complete: false })
    await vi.waitFor(() => expect(said('save_incomplete')).toHaveLength(1))
    expect(said('first_save')).toHaveLength(0)
    expect(push).toHaveBeenCalledWith({ message: 'client.offline.save_incomplete|{}|', variant: 'info', autoHide: 10000 })

    // Another run that is still short does not say it again.
    await s.offlineStore.refreshSaved()
    expect(said('save_incomplete')).toHaveLength(1)

    // Once everything is saved, the first-save message comes.
    lose = false
    await s.offlineStore.refreshSaved()
    await vi.waitFor(() => expect(said('first_save')).toHaveLength(1))
    expect(s.offlineStore.prefetch).toMatchObject({ groups: 1, groupsWanted: 1, complete: true })
  })

  it('does not say a save is short just because an older, short record was read at start-up', async () => {
    const s = build()
    current = s
    await s.storage.kvSet('prefetch', {
      owner: '12', at: 5000, groups: 0, events: 0, eventsWanted: 0, state: 'done', calls: {}, groupIds: [1], mine: [], firstRunDone: false,
    })

    await s.services.start()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(s.toast.toasts.filter((x) => x.message.startsWith('client.offline.save_incomplete'))).toEqual([])
  })

  it('each person gets their own messages: signing out starts them afresh', async () => {
    const s = await started()
    await comesBack(s)
    await vi.waitFor(() => expect(s.toast.toasts.map((x) => x.message)).toContain('client.offline.first_save|{}|'))
    s.toast.clear()

    s.session.user = null
    s.auth.token = null
    await s.services.onSignOut({ keepUnsent: true, userId: 7 })
    s.auth.token = '13|other'
    s.session.user = { id: 8 }
    s.services.confirmSession(8)
    await s.services.sessionChanged()
    await s.offlineStore.refreshSaved()

    await vi.waitFor(() => expect(s.toast.toasts.map((x) => x.message)).toContain('client.offline.first_save|{}|'))
  })

  it('the first finished saving of groups and events says so once', async () => {
    const s = await started()
    await comesBack(s)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))
    expect(s.toast.toasts.map((x) => x.message)).toEqual(['client.offline.first_save|{}|'])

    await s.offlineStore.refreshSaved()
    expect(s.toast.toasts.filter((x) => x.message.startsWith('client.offline.first_save'))).toHaveLength(1)
  })

  it('remembers when something was last sent, even when other items are still waiting', async () => {
    const s = await started()
    await comesBack(s)
    s.services.confirmSession(7)
    s.rawApi.device.create
      .mockImplementationOnce(async () => ({ id: 101, device: serverRow(101), stats: {} }))
      .mockRejectedValue(new TypeError('Failed to fetch'))
    await s.services.outbox.addCreate(5, PAYLOAD)
    await s.services.outbox.addCreate(5, { ...PAYLOAD, brand: 'Other' })

    await s.offlineStore.sendNow()

    expect(s.offlineStore.waiting).toBe(1)
    expect(s.offlineStore.lastSentAt).toEqual(expect.any(Number))
    expect(s.offlineStore.allSentAt).toBeNull()
  })
})

describe('who is signed in becomes known after the layer started', () => {
  async function restartedWithNoSignal() {
    const s = build({ user: null })
    current = s
    // Written by an earlier run: this person's items, the saved-ahead state, the last send.
    await s.storage.put('outbox', { id: 'a', seq: 1, userId: 7, eventId: 5, kind: 'device.create', deviceId: null, localId: -1, state: 'queued', payload: PAYLOAD, attempts: 0, refusals: 0 })
    await s.storage.put('outbox', { id: 'b', seq: 2, userId: 7, eventId: 5, kind: 'photo.add', deviceId: null, localId: -1, photoId: 'p', state: 'queued', attempts: 0, refusals: 0 })
    await s.storage.kvSet('prefetch', { owner: '12', at: 5000, groups: 2, events: 3, state: 'done', calls: {}, groupIds: [], mine: [], firstRunDone: true })
    await s.storage.kvSet('lastSent', 4000)
    await s.services.start()

    return s
  }

  it('with no signal and a saved session: this person\'s items are waiting, nobody else\'s', async () => {
    const s = await restartedWithNoSignal()
    // The layer starts before the saved session is restored.
    expect(s.offlineStore.otherUsers).toBe(true)

    await saveSession(s.storage, '12', { user: { id: 7 } })
    await bootSession({ services: s.services, auth: s.auth, session: s.session, fetchSession: async () => { throw NO_SIGNAL } })

    await vi.waitFor(() => expect(s.offlineStore.waiting).toBe(2))
    expect(s.offlineStore).toMatchObject({ waitingItems: 1, otherUsers: false, failedItems: 0 })
    expect(s.services.confirmedUserId).toBeNull()
  })

  it('shows the saved-ahead state and the last send once the person is known', async () => {
    const s = await restartedWithNoSignal()
    await saveSession(s.storage, '12', { user: { id: 7 } })
    await bootSession({ services: s.services, auth: s.auth, session: s.session, fetchSession: async () => { throw NO_SIGNAL } })

    await vi.waitFor(() => expect(s.offlineStore.prefetch).toMatchObject({ state: 'done', groups: 2, events: 3, at: 5000 }))
    expect(s.offlineStore.lastSentAt).toBe(4000)
  })

  it('a live confirmation recomputes the summary', async () => {
    const s = await restartedWithNoSignal()
    s.session.user = { id: 7 }
    s.rawApi.device.create.mockRejectedValue(NO_SIGNAL)
    s.services.confirmSession(7)

    await vi.waitFor(() => expect(s.offlineStore.otherUsers).toBe(false))
    expect(s.offlineStore).toMatchObject({ waiting: 2, waitingItems: 1 })
  })

  it('signing out empties the summary and forgets the last send', async () => {
    const s = await restartedWithNoSignal()
    s.session.user = { id: 7 }
    await s.services.sessionChanged()
    expect(s.offlineStore.waitingItems).toBe(1)

    s.session.user = null
    await s.services.onSignOut({ keepUnsent: true, userId: 7 })

    expect(s.offlineStore).toMatchObject({ waiting: 0, waitingItems: 0, otherUsers: true, lastSentAt: null })
    expect(await s.storage.kvGet('lastSent')).toBeUndefined()
  })

  it('a send that completes is remembered across a restart', async () => {
    const s = await started()
    await comesBack(s)
    s.services.confirmSession(7)
    await s.services.outbox.addCreate(5, PAYLOAD)
    await s.offlineStore.sendNow()

    expect(await s.storage.kvGet('lastSent')).toBe(s.offlineStore.lastSentAt)
    expect(s.offlineStore.lastSentAt).toEqual(expect.any(Number))
  })
})

describe('the buttons on the sheet', () => {
  it('send now flushes and resolves when the flush has finished', async () => {
    const s = await started()
    await s.services.outbox.addCreate(5, PAYLOAD)
    await comesBack(s)
    s.services.confirmSession(7)

    await s.offlineStore.sendNow()

    expect(s.rawApi.device.create).toHaveBeenCalledTimes(1)
    expect(s.offlineStore.waiting).toBe(0)
  })

  it('try again makes a not-sent item waiting and sends it', async () => {
    const s = await started({ signal: true })
    s.services.confirmSession(7)
    s.rawApi.device.create.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'APIError', status: 422, data: {} }))
    const op = await s.services.outbox.addCreate(5, PAYLOAD)
    await s.services.sync.flush()
    await vi.waitFor(() => expect(s.offlineStore.failed).toBe(1))

    await s.offlineStore.retry(op.id)

    await vi.waitFor(() => expect(s.offlineStore.failed).toBe(0))
    await vi.waitFor(() => expect(s.rawApi.device.create).toHaveBeenCalledTimes(2))
  })

  it('remove from this phone discards the item and reads the event again', async () => {
    const s = await started({ signal: true })
    s.services.confirmSession(7)
    s.rawApi.device.create.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'APIError', status: 422, data: {} }))
    const op = await s.services.outbox.addCreate(5, PAYLOAD)
    await s.services.sync.flush()
    await vi.waitFor(() => expect(s.offlineStore.failed).toBe(1))

    await s.offlineStore.discard(op.id)

    expect(s.offlineStore.failed).toBe(0)
    expect(await s.services.outbox.ops()).toEqual([])
    expect(s.devicesStore.refreshEvent).toHaveBeenCalledWith(5)
  })

  it('refresh my events runs the saving again, forcing past the 10 minute rule', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    await comesBack(s)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))
    const before = s.asked.filter((name) => name === 'user.myGroups').length

    await s.offlineStore.refreshSaved()

    // Saved a moment ago, so only a forced run asks again.
    expect(s.asked.filter((name) => name === 'user.myGroups').length).toBe(before + 1)
  })
})

describe('signing out', () => {
  async function stocked(options) {
    const s = await started(options)
    const { storage } = s
    await storage.put('cache', { key: '12|/api/v2/x', owner: '12', savedAt: 1, body: {} })
    await storage.put('eventDevices', { key: '12|5', eventId: 5, savedAt: 1, gen: 0, devices: [serverRow(100)] })
    await saveSession(storage, '12', { user: { id: 7 } })
    await storage.kvSet('prefetch', { owner: '12' })
    await storage.kvSet('photoAttempts', [{ at: 1 }])
    await storage.kvSet('idmap:-1', 101)
    await storage.put('photos', { id: 'mine', bytes: new ArrayBuffer(4), type: 'image/jpeg', size: 4 })
    await storage.put('photos', { id: 'theirs', bytes: new ArrayBuffer(4), type: 'image/jpeg', size: 4 })
    await storage.put('photos', { id: 'orphan', bytes: new ArrayBuffer(4), type: 'image/jpeg', size: 4 })
    await storage.put('outbox', { id: 'op-mine', seq: 1, userId: 7, eventId: 5, kind: 'photo.add', deviceId: 100, localId: null, photoId: 'mine', state: 'queued' })
    await storage.put('outbox', { id: 'op-theirs', seq: 2, userId: 8, eventId: 5, kind: 'photo.add', deviceId: 100, localId: null, photoId: 'theirs', state: 'queued' })
    s.services.confirmedUserId = 7

    return s
  }

  const ids = async (storage, name) => (await storage.all(name)).map((r) => r.id ?? r.key).sort()

  it('keeps unsent items: wipes what was saved for reading, keeps the waiting list, its photos and the id map', async () => {
    const s = await stocked()

    await s.services.onSignOut({ keepUnsent: true })

    expect(await s.storage.all('cache')).toEqual([])
    expect(await s.storage.all('eventDevices')).toEqual([])
    expect(await s.storage.kvGet('session')).toBeUndefined()
    expect(await s.storage.kvGet('prefetch')).toBeUndefined()
    expect(await s.storage.kvGet('photoAttempts')).toBeUndefined()
    expect(await s.storage.kvGet('idmap:-1')).toBe(101)
    expect(await ids(s.storage, 'outbox')).toEqual(['op-mine', 'op-theirs'])
    // The photo nothing points at is tidied; the ones with items stay.
    expect(await ids(s.storage, 'photos')).toEqual(['mine', 'theirs'])
    expect(s.services.confirmedUserId).toBeNull()
  })

  it('forgetting the reading copies leaves the waiting items and photos alone', async () => {
    const s = await stocked()
    await s.storage.kvSet('photoAttempts', [{ deviceLabel: 'Kettle' }])

    await s.services.forgetReadingCopies()

    expect(await s.storage.all('cache')).toEqual([])
    expect(await s.storage.kvGet('photoAttempts')).toBeUndefined()
    expect(await ids(s.storage, 'outbox')).toEqual(['op-mine', 'op-theirs'])
    expect(await ids(s.storage, 'photos')).toEqual(['mine', 'orphan', 'theirs'])
  })

  it('without keeping them: removes this person\'s waiting items and photos, and the id map once nothing needs it', async () => {
    const s = await stocked()

    await s.services.onSignOut({ keepUnsent: false, userId: 7 })

    // Another person's waiting item is not this person's to throw away.
    expect(await ids(s.storage, 'outbox')).toEqual(['op-theirs'])
    expect(await ids(s.storage, 'photos')).toEqual(['theirs'])
    expect(await s.storage.kvGet('idmap:-1')).toBe(101)

    await s.services.onSignOut({ keepUnsent: false, userId: 8 })
    expect(await s.storage.all('outbox')).toEqual([])
    expect(await s.storage.all('photos')).toEqual([])
    expect(await s.storage.kvGet('idmap:-1')).toBeUndefined()
  })

  it('starts the saving again from nothing for the next person', async () => {
    const s = await stocked()
    s.session.user = null

    await s.services.onSignOut({ keepUnsent: true })

    expect(s.services.prefetch.state.at).toBeNull()
    expect(s.offlineStore.waiting).toBe(0)
    expect(s.offlineStore.otherUsers).toBe(true)
  })
})

describe('start', () => {
  it('prunes old saved pages, tidies photos nothing points to, and puts items that were being sent back in the list', async () => {
    current = build()
    const { storage, services } = current
    await storage.put('cache', { key: 'old', owner: '12', savedAt: Date.now() - 90 * 86400000, body: {} })
    await storage.put('photos', { id: 'orphan', bytes: new ArrayBuffer(4), type: 'image/jpeg', size: 4 })
    const op = await services.outbox.addCreate(5, PAYLOAD)
    await storage.put('outbox', { ...op, state: 'sending' })

    await services.start()

    expect(await storage.all('cache')).toEqual([])
    expect(await storage.all('photos')).toEqual([])
    await vi.waitFor(async () => expect((await services.outbox.ops())[0].state).toBe('queued'))
  })

  it('does not wait for any request', async () => {
    current = build()
    current.request.mockImplementation(() => new Promise(() => {}))
    current.rawApi.session.fetch.mockImplementation(() => new Promise(() => {}))

    await expect(Promise.race([current.services.start().then(() => 'started'), new Promise((r) => setTimeout(() => r('waited'), 500))])).resolves.toBe('started')
  })
})

describe('a session that could not be confirmed at start', () => {
  it('is confirmed again on resume while the site is reachable, and the waiting item then goes', async () => {
    const s = await started({ signal: true })
    s.rawApi.session.fetch.mockRejectedValue(NO_SIGNAL)
    await saveSession(s.storage, '12', { user: { id: 7 } })
    await bootSession({ services: s.services, auth: s.auth, session: s.session, fetchSession: async () => { throw NO_SIGNAL } })
    s.services.pause()
    await s.services.outbox.addCreate(5, PAYLOAD)
    expect(s.services.confirmedUserId).toBeNull()

    s.rawApi.session.fetch.mockResolvedValue({ data: { user: { id: 7 }, config: {}, flags: {} } })
    s.services.resume()

    await vi.waitFor(() => expect(s.services.confirmedUserId).toBe(7))
    await vi.waitFor(() => expect(s.rawApi.device.create).toHaveBeenCalledTimes(1))
  })
})

describe('resume', () => {
  it('asks the connection and the sender, and saves again when the last run is old', async () => {
    const s = await started()
    await vi.waitFor(() => expect(s.offlineStore.online).toBe(false))
    await comesBack(s)
    await vi.waitFor(() => expect(s.offlineStore.prefetch.state).toBe('done'))
    const before = s.request.mock.calls.length
    const groupAsks = () => s.asked.filter((name) => name === 'user.myGroups').length
    const asksBefore = groupAsks()

    s.services.pause()
    s.services.resume()

    await vi.waitFor(() => expect(s.request.mock.calls.length).toBeGreaterThan(before))
    // Saved a moment ago: no new run yet.
    expect(groupAsks()).toBe(asksBefore)
  })
})

