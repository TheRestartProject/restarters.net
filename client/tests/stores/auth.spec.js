import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setOffline } from '../../app/offline/runtime.js'
import { createMemoryStorage } from '../../app/offline/storage.js'
import { loadSession, saveSession } from '../../app/offline/sessionCache.js'
import { useAuthStore } from '../../app/stores/auth.js'

describe('stores/auth', () => {
  let mockApi

  beforeEach(() => {
    setActivePinia(createPinia())

    mockApi = {
      auth: {
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
      },
      session: {
        fetch: vi.fn(),
      },
    }

    // useNuxtApp is stubbed globally in tests/setup.ts; override its return
    // value for this suite.
    vi.stubGlobal('useNuxtApp', () => ({ $api: mockApi }))

    // login/register/clear refresh the session store, which calls
    // $api.session.fetch — give it a sensible default response.
    mockApi.session.fetch.mockResolvedValue({
      data: {
        user: { id: 1, name: 'Jane', role_name: 'Restarter' },
        config: { frontend_url: 'http://localhost:3000' },
        flags: { onboarding: false },
      },
    })
  })

  it('starts logged out', () => {
    const store = useAuthStore()
    expect(store.loggedIn).toBe(false)
    expect(store.token).toBeNull()
  })

  it('login stores the token and user from the API response', async () => {
    mockApi.auth.login.mockResolvedValueOnce({
      data: { token: 'tok-1', user: { id: 1, name: 'Jane' } },
    })

    const store = useAuthStore()
    await store.login({ email: 'jane@bloggs.net', password: 'passw0rd' })

    expect(store.token).toBe('tok-1')
    // The session refresh replaces the login summary with the fuller
    // session user (canonical source).
    expect(store.user).toEqual({ id: 1, name: 'Jane', role_name: 'Restarter' })
    expect(store.loggedIn).toBe(true)

    // The navbar renders from the session store, so login must refresh it
    // (regression caught by e2e: dashboard greeted the user while the navbar
    // still showed Sign in).
    const { useSessionStore } = await import('../../app/stores/session.js')
    expect(mockApi.session.fetch).toHaveBeenCalled()
    expect(useSessionStore().user?.name).toBe('Jane')
  })

  it('register stores the token and user from the API response', async () => {
    mockApi.auth.register.mockResolvedValueOnce({
      data: { token: 'tok-2', user: { id: 2, name: 'Bob' } },
    })
    mockApi.session.fetch.mockResolvedValue({
      data: {
        user: { id: 2, name: 'Bob', role_name: 'Restarter' },
        config: {},
        flags: {},
      },
    })

    const store = useAuthStore()
    await store.register({
      name: 'Bob',
      email: 'bob@bloggs.net',
      password: 'passw0rd',
      password_confirmation: 'passw0rd',
      age: 30,
      country: 'UK',
      consent_gdpr: true,
      consent_future_data: true,
    })

    expect(mockApi.auth.register).toHaveBeenCalledTimes(1)
    expect(store.token).toBe('tok-2')
    expect(store.user).toEqual({ id: 2, name: 'Bob', role_name: 'Restarter' })
    expect(store.loggedIn).toBe(true)
  })

  it('logout calls the API and clears local state', async () => {
    const store = useAuthStore()
    store.token = 'tok-1'
    store.user = { id: 1, name: 'Jane' }

    mockApi.auth.logout.mockResolvedValueOnce({ message: 'Logged out' })

    await store.logout()

    expect(mockApi.auth.logout).toHaveBeenCalledTimes(1)
    expect(store.token).toBeNull()
    expect(store.user).toBeNull()

    // Session context downgrades to guest immediately on logout.
    const { useSessionStore } = await import('../../app/stores/session.js')
    expect(useSessionStore().user).toBeNull()
  })

  it('fetchSession replaces the user summary with the full session user', async () => {
    mockApi.session.fetch.mockResolvedValueOnce({
      data: {
        user: { id: 1, name: 'Jane', role_name: 'Administrator' },
        config: {},
        flags: {},
      },
    })

    const store = useAuthStore()
    store.token = 'tok-1'
    store.user = { id: 1, name: 'Jane' }

    await store.fetchSession()

    expect(store.user).toEqual({
      id: 1,
      name: 'Jane',
      role_name: 'Administrator',
    })
  })

  // The wiki's Logout link brings people here whose Restarters login may have lapsed; the API still clears the
  // wiki's login cookies for them.
  it('logout calls the API without a token too', async () => {
    const store = useAuthStore()
    store.token = null
    mockApi.auth.logout.mockResolvedValueOnce({ message: 'Logged out.' })

    await store.logout()

    expect(mockApi.auth.logout).toHaveBeenCalledTimes(1)
    expect(store.token).toBeNull()
  })

  it('clear() removes local state without calling the API', () => {
    const store = useAuthStore()
    store.token = 'tok-1'
    store.user = { id: 1, name: 'Jane' }

    store.clear()

    expect(store.token).toBeNull()
    expect(store.user).toBeNull()
    expect(mockApi.auth.logout).not.toHaveBeenCalled()
  })

  describe('the site look after signing out', () => {
    const site = () => ({ theme: { accent: '#7b1fa2' }, logo: 'https://example.test/logo.png' })

    afterEach(() => {
      vi.stubGlobal('useRuntimeConfig', () => ({ public: {} }))
    })

    it('in the app the site was the person\'s own network, so it goes with them', async () => {
      vi.stubGlobal('useRuntimeConfig', () => ({ public: { isApp: true } }))
      const { useSessionStore } = await import('../../app/stores/session.js')
      const session = useSessionStore()
      session.$patch({ loaded: true, site: site() })
      const store = useAuthStore()
      store.$patch({ token: 't', user: { id: 1 } })

      store.clear()

      expect(session.site).toBeNull()
    })

    // A sign-in that has run out is found at start-up, before the session has
    // loaded. The look kept for the first paint has to go then as well, or the
    // sign-in page and the next start wear the last person's network colours.
    it('in the app the saved copy of the look goes even before the session has loaded', async () => {
      vi.stubGlobal('useRuntimeConfig', () => ({ public: { isApp: true } }))
      const { useSessionStore } = await import('../../app/stores/session.js')
      const { useThemeStore } = await import('../../app/stores/theme.js')
      const theme = useThemeStore()
      theme.setSite(site())
      expect(localStorage.getItem('restarters_site_theme')).not.toBeNull()
      const session = useSessionStore()
      expect(session.loaded).toBe(false)
      const store = useAuthStore()
      store.$patch({ token: 'expired', user: null })

      store.clear()

      expect(localStorage.getItem('restarters_site_theme')).toBeNull()
      expect(theme.siteTheme).toBeNull()
      expect(theme.siteLogo).toBeNull()
    })

    it('on the web the saved copy of the look stays', async () => {
      vi.stubGlobal('useRuntimeConfig', () => ({ public: { isApp: false } }))
      const { useThemeStore } = await import('../../app/stores/theme.js')
      const theme = useThemeStore()
      theme.setSite(site())
      const store = useAuthStore()
      store.$patch({ token: 't', user: { id: 1 } })

      store.clear()

      expect(localStorage.getItem('restarters_site_theme')).not.toBeNull()
      expect(theme.siteTheme).toEqual(site().theme)
    })

    it('on the web the site is the address the browser is on, and stays', async () => {
      vi.stubGlobal('useRuntimeConfig', () => ({ public: { isApp: false } }))
      const { useSessionStore } = await import('../../app/stores/session.js')
      const session = useSessionStore()
      session.$patch({ loaded: true, site: site() })
      const store = useAuthStore()
      store.$patch({ token: 't', user: { id: 1 } })

      store.clear()

      expect(session.site).toEqual(site())
    })
  })

  describe('with the offline layer on', () => {
    let services

    beforeEach(() => {
      services = {
        storage: createMemoryStorage(),
        confirmedUserId: null,
        sessionPending: true,
        confirmSession: vi.fn(),
        onSignOut: vi.fn(async () => {}),
        forgetReadingCopies: vi.fn(async () => {}),
      }
      setOffline(services)
    })

    afterEach(() => setOffline(null))

    it('signing in saves the live session for the token and confirms the person', async () => {
      mockApi.auth.login.mockResolvedValueOnce({ data: { token: '12|secret', user: { id: 1, name: 'Jane' } } })

      await useAuthStore().login({ email: 'jane@bloggs.net', password: 'passw0rd' })

      expect(services.confirmSession).toHaveBeenCalledWith(1)
      expect((await loadSession(services.storage, '12'))?.user?.id).toBe(1)
    })

    it('registering does the same', async () => {
      mockApi.auth.register.mockResolvedValueOnce({ data: { token: '13|secret', user: { id: 1, name: 'Jane' } } })

      await useAuthStore().register({ name: 'Jane' })

      expect(services.confirmSession).toHaveBeenCalledWith(1)
    })

    it('a session that cannot be saved never fails the sign-in', async () => {
      services.storage = { kvSet: () => Promise.reject(new Error('disk full')) }
      mockApi.auth.login.mockResolvedValueOnce({ data: { token: '12|secret', user: { id: 1 } } })

      await expect(useAuthStore().login({})).resolves.toBeTruthy()
      expect(services.confirmSession).toHaveBeenCalledWith(1)
    })

    it('logout keeps unsent items by default', async () => {
      mockApi.auth.logout.mockResolvedValueOnce({})
      const store = useAuthStore()
      store.token = '12|secret'
      const { useSessionStore } = await import('../../app/stores/session.js')
      useSessionStore().user = { id: 4 }

      await store.logout()

      expect(store.token).toBeNull()
      expect(services.onSignOut).toHaveBeenCalledWith({ keepUnsent: true, userId: 4 })
    })

    it('signing out forgets the lists on screen, so the next person never sees waiting rows', async () => {
      const { useDevicesStore } = await import('../../app/stores/devices.js')
      const { useEventsStore } = await import('../../app/stores/events.js')
      mockApi.auth.logout.mockResolvedValueOnce({})
      const devices = useDevicesStore()
      devices.byEvent[5] = { data: [{ id: -1, sync: 'queued' }], loading: false, error: null, loaded: true, saved: null }
      useEventsStore().current.data = { id: 5 }
      const store = useAuthStore()
      store.token = '12|secret'

      await store.logout()

      expect(devices.byEvent).toEqual({})
      expect(useEventsStore().current.data).toBeNull()
    })

    it('a 401 clear() forgets them too', async () => {
      const { useDevicesStore } = await import('../../app/stores/devices.js')
      const devices = useDevicesStore()
      devices.byEvent[5] = { data: [{ id: -1 }], loading: false, error: null, loaded: true, saved: null }

      useAuthStore().clear()

      expect(devices.byEvent).toEqual({})
    })

    it('logout can throw the unsent items away', async () => {
      mockApi.auth.logout.mockResolvedValueOnce({})
      const store = useAuthStore()
      store.token = '12|secret'

      await store.logout({ keepUnsent: false })

      expect(services.onSignOut).toHaveBeenCalledWith({ keepUnsent: false, userId: null })
    })

    it('logout still signs out when the wipe fails', async () => {
      services.onSignOut.mockRejectedValueOnce(new Error('storage'))
      mockApi.auth.logout.mockResolvedValueOnce({})
      const store = useAuthStore()
      store.token = '12|secret'

      await expect(store.logout()).resolves.toBeUndefined()
      expect(store.token).toBeNull()
    })

    it('clear() forgets the saved session and who was confirmed, and the saved pages, but not the waiting items', async () => {
      await saveSession(services.storage, '12', { user: { id: 1 } })
      await services.storage.put('outbox', { id: 'op1' })
      services.confirmedUserId = 1
      const store = useAuthStore()
      store.token = '12|secret'

      store.clear()
      await vi.waitFor(async () => expect(await loadSession(services.storage, '12')).toBeNull())

      expect(services.confirmedUserId).toBeNull()
      expect(services.sessionPending).toBe(false)
      expect(await services.storage.get('outbox', 'op1')).toBeTruthy()
      expect(services.forgetReadingCopies).toHaveBeenCalled()
      expect(services.onSignOut).not.toHaveBeenCalled()
    })
  })

  it('does nothing extra with the layer off', async () => {
    mockApi.auth.logout.mockResolvedValueOnce({})
    const store = useAuthStore()
    store.token = 'tok-1'

    await expect(store.logout({ keepUnsent: false })).resolves.toBeUndefined()
    expect(store.token).toBeNull()
  })
})
