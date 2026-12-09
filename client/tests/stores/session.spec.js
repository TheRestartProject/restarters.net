import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../../app/stores/auth.js'
import { useSessionStore } from '../../app/stores/session.js'

describe('stores/session', () => {
  let mockApi

  beforeEach(() => {
    setActivePinia(createPinia())

    mockApi = {
      session: {
        fetch: vi.fn(),
        save: vi.fn(),
      },
      user: {
        dismissOnboarding: vi.fn(),
      },
    }

    // useNuxtApp is stubbed globally in tests/setup.ts; override its return
    // value for this suite.
    vi.stubGlobal('useNuxtApp', () => ({ $api: mockApi }))
  })

  it('starts unloaded', () => {
    const store = useSessionStore()
    expect(store.loaded).toBe(false)
    expect(store.user).toBeNull()
    expect(store.config).toBeNull()
    expect(store.flags).toBeNull()
  })

  it('fetch() populates user/config/flags and marks loaded', async () => {
    const sessionData = {
      user: { id: 1, name: 'Jane', role_name: 'Administrator' },
      config: { discourse_url: 'https://talk.example.com' },
      flags: { onboarding: false },
    }
    mockApi.session.fetch.mockResolvedValueOnce({ data: sessionData })

    const store = useSessionStore()
    const result = await store.fetch()

    expect(store.user).toEqual(sessionData.user)
    expect(store.config).toEqual(sessionData.config)
    expect(store.flags).toEqual(sessionData.flags)
    expect(store.loaded).toBe(true)
    expect(result).toEqual(sessionData)
  })

  it('fetch() keeps the auth store user summary in step', async () => {
    mockApi.session.fetch.mockResolvedValueOnce({
      data: {
        user: { id: 1, name: 'Jane', role_name: 'Host' },
        config: {},
        flags: {},
      },
    })

    const sessionStore = useSessionStore()
    const authStore = useAuthStore()
    authStore.user = { id: 1, name: 'Jane' }

    await sessionStore.fetch()

    expect(authStore.user).toEqual({
      id: 1,
      name: 'Jane',
      role_name: 'Host',
    })
  })

  it('fetch() with a logged-out session sets user to null', async () => {
    mockApi.session.fetch.mockResolvedValueOnce({
      data: { user: null, config: {}, flags: {} },
    })

    const store = useSessionStore()
    await store.fetch()

    expect(store.user).toBeNull()
    expect(store.loaded).toBe(true)
  })

  describe('dismissOnboarding', () => {
    it('flips flags.onboarding to false immediately and calls the API', async () => {
      mockApi.user.dismissOnboarding.mockResolvedValueOnce({ data: { onboarding: false } })

      const store = useSessionStore()
      store.flags = { onboarding: true }

      await store.dismissOnboarding()

      expect(store.flags.onboarding).toBe(false)
      expect(mockApi.user.dismissOnboarding).toHaveBeenCalledTimes(1)
    })

    it('still clears the flag locally when the API call fails', async () => {
      mockApi.user.dismissOnboarding.mockRejectedValueOnce({ status: 404 })

      const store = useSessionStore()
      store.flags = { onboarding: true }

      await expect(store.dismissOnboarding()).resolves.toBeUndefined()

      expect(store.flags.onboarding).toBe(false)
    })

    it('is a no-op on flags when flags has not been loaded yet', async () => {
      mockApi.user.dismissOnboarding.mockResolvedValueOnce({ data: {} })

      const store = useSessionStore()
      expect(store.flags).toBeNull()

      await store.dismissOnboarding()

      expect(store.flags).toBeNull()
    })
  })

  describe('saveLocale', () => {
    it('PATCHes the locale and replaces user/config/flags with the response', async () => {
      const sessionData = {
        user: { id: 1, name: 'Jane', language: 'fr' },
        config: { discourse_url: 'https://talk.example.com' },
        flags: { onboarding: false },
      }
      mockApi.session.save.mockResolvedValueOnce({ data: sessionData })

      const store = useSessionStore()
      const authStore = useAuthStore()
      const result = await store.saveLocale('fr')

      expect(mockApi.session.save).toHaveBeenCalledWith({ locale: 'fr' })
      expect(store.user).toEqual(sessionData.user)
      expect(store.config).toEqual(sessionData.config)
      expect(store.flags).toEqual(sessionData.flags)
      expect(authStore.user).toEqual(sessionData.user)
      expect(result).toEqual(sessionData)
    })

    it('takes the site block the reply carries, so its theme and logo follow', async () => {
      const site = { name: 'Repair Together', theme: { accent: '#c2410c' }, logo: 'https://example.org/l.png' }
      mockApi.session.save.mockResolvedValueOnce({ data: { user: { id: 1 }, config: {}, flags: {}, site } })

      const store = useSessionStore()
      await store.saveLocale('fr')

      expect(store.site).toEqual(site)
    })

    it('keeps the site it had when a reply leaves the block out', async () => {
      mockApi.session.save.mockResolvedValueOnce({ data: { user: { id: 1 }, config: {}, flags: {} } })

      const store = useSessionStore()
      store.site = { name: 'Repair Together' }
      await store.saveLocale('fr')

      expect(store.site).toEqual({ name: 'Repair Together' })
    })

    it('rejects when the API call fails, leaving prior state untouched', async () => {
      mockApi.session.save.mockRejectedValueOnce({ status: 401 })

      const store = useSessionStore()
      store.user = { id: 1, name: 'Jane' }

      await expect(store.saveLocale('fr')).rejects.toEqual({ status: 401 })
      expect(store.user).toEqual({ id: 1, name: 'Jane' })
    })
  })

  it('restore applies a saved payload like fetch does, without calling the API', () => {
    const store = useSessionStore()
    store.restore({ user: { id: 3 }, config: { a: 1 }, flags: { b: 2 }, site: { shortname: 'x' } })

    expect(mockApi.session.fetch).not.toHaveBeenCalled()
    expect(store.user).toEqual({ id: 3 })
    expect(store.config).toEqual({ a: 1 })
    expect(store.flags).toEqual({ b: 2 })
    expect(store.site).toEqual({ shortname: 'x' })
    expect(store.loaded).toBe(true)
    expect(useAuthStore().user).toEqual({ id: 3 })
  })

  it('restore tolerates a payload with no site', () => {
    const store = useSessionStore()
    store.restore({ user: { id: 3 }, config: {}, flags: {} })
    expect(store.site).toBeNull()
  })
})
