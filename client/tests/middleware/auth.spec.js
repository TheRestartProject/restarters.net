import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import authMiddleware from '../../app/middleware/auth.global.ts'
import { setOffline } from '../../app/offline/runtime.js'
import { useAuthStore } from '../../app/stores/auth.js'

describe('middleware/auth.global', () => {
  let navigateToMock

  beforeEach(() => {
    setActivePinia(createPinia())
    navigateToMock = vi.fn()
    vi.stubGlobal('navigateTo', navigateToMock)
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBase: 'https://restarters.net' } }))
  })

  function route({ auth, role, fullPath = '/somewhere', path = '/somewhere' } = {}) {
    return { meta: { auth, role }, fullPath, path }
  }

  it('does nothing for routes that do not require auth', () => {
    const result = authMiddleware(route({ auth: undefined }), route())
    expect(result).toBeUndefined()
    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('redirects to /login with a redirect query when logged out', () => {
    authMiddleware(route({ auth: true, fullPath: '/dashboard' }), route())

    expect(navigateToMock).toHaveBeenCalledWith('/login?redirect=%2Fdashboard')
  })

  it('allows through when logged in and no role is required', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Restarter' }

    authMiddleware(route({ auth: true }), route())

    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('allows through when the role matches exactly', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Administrator' }

    authMiddleware(route({ auth: true, role: 'Administrator' }), route())

    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('redirects to /forbidden when the role does not match', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Restarter' }

    authMiddleware(route({ auth: true, role: 'Administrator' }), route())

    expect(navigateToMock).toHaveBeenCalledWith('/forbidden')
  })

  it('Root satisfies any required role', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Root' }

    authMiddleware(route({ auth: true, role: 'Administrator' }), route())

    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('redirects to /forbidden when logged in but there is no role_name at all', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1 }

    authMiddleware(route({ auth: true, role: 'Administrator' }), route())

    expect(navigateToMock).toHaveBeenCalledWith('/forbidden')
  })

  it('redirects unconsented users to the consent page with a redirect query', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Restarter', consent: { given: false } }

    authMiddleware(route({ auth: true, fullPath: '/dashboard', path: '/dashboard' }), route())

    expect(navigateToMock).toHaveBeenCalledWith('/user/consent?redirect=%2Fdashboard')
  })

  it('does not consent-redirect while the session user is still loading', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = null

    authMiddleware(route({ auth: true }), route())

    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('does not consent-redirect consented users', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Restarter', consent: { given: true } }

    authMiddleware(route({ auth: true }), route())

    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('lets unconsented users reach the consent page itself', () => {
    const authStore = useAuthStore()
    authStore.token = 'tok-1'
    authStore.user = { id: 1, role_name: 'Restarter', consent: { given: false } }

    authMiddleware(route({ auth: true, path: '/user/consent', fullPath: '/user/consent' }), route())

    expect(navigateToMock).not.toHaveBeenCalled()
  })

  // Guest-only pages. Legacy gated these with Laravel's `guest` middleware
  // (RegisterController's unconditional $this->middleware('guest'), and
  // LoginController's ->except(['index',...]) which exempted a method that does
  // not exist, so the login form was gated too). A logged-in user was bounced.
  describe('guest-only pages', () => {
    function guestRoute(path = '/login') {
      return { meta: { guest: true }, fullPath: path, path }
    }

    it('bounces a logged-in user off a guest-only page', () => {
      const authStore = useAuthStore()
      authStore.token = 'tok-1'
      authStore.user = { id: 1, role_name: 'Restarter' }

      authMiddleware(guestRoute('/login'), route())

      expect(navigateToMock).toHaveBeenCalledWith('/dashboard')
    })

    // Talk's "Log in" lands a user with no Laravel web session on
    // /login?redirect=<the /discourse/sso URL>; login.vue sends them back to
    // Talk through the SSO bridge, so they must reach it even when logged in.
    it('lets a logged-in user reach the login page on the way back to Talk', () => {
      const authStore = useAuthStore()
      authStore.token = 'tok-1'
      authStore.user = { id: 1, role_name: 'Restarter' }
      const sso = 'https://restarters.net/discourse/sso?sso=abc&sig=def'

      const result = authMiddleware({ ...guestRoute('/login'), query: { redirect: sso } }, route())

      expect(result).toBeUndefined()
      expect(navigateToMock).not.toHaveBeenCalled()
    })

    it('still bounces a logged-in user off the login page for an app path', () => {
      const authStore = useAuthStore()
      authStore.token = 'tok-1'
      authStore.user = { id: 1, role_name: 'Restarter' }

      authMiddleware({ ...guestRoute('/login'), query: { redirect: '/group/view/9' } }, route())

      expect(navigateToMock).toHaveBeenCalledWith('/dashboard')
    })

    it('lets a logged-out visitor through to a guest-only page', () => {
      authMiddleware(guestRoute('/user/register'), route())

      expect(navigateToMock).not.toHaveBeenCalled()
    })

    it('does not apply the auth gate to guest-only pages', () => {
      // guest pages must not also be treated as auth-required
      const result = authMiddleware(guestRoute('/login'), route())

      expect(result).toBeUndefined()
      expect(navigateToMock).not.toHaveBeenCalled()
    })
  })

  describe('offline layer', () => {
    afterEach(() => setOffline(null))

    function signedInWithNoUser() {
      const authStore = useAuthStore()
      authStore.token = '12|tok'
      authStore.user = null
    }

    it('skips the role check while the session is pending', () => {
      setOffline({ sessionPending: true })
      signedInWithNoUser()

      expect(authMiddleware(route({ auth: true, role: 'Administrator' }), route())).toBeUndefined()
      expect(navigateToMock).not.toHaveBeenCalled()
    })

    it('still sends a guest to sign in while the session is pending', () => {
      setOffline({ sessionPending: true })

      authMiddleware(route({ auth: true, fullPath: '/dashboard' }), route())

      expect(navigateToMock).toHaveBeenCalledWith('/login?redirect=%2Fdashboard')
    })

    it('checks roles as usual when the session is not pending', () => {
      setOffline({ sessionPending: false })
      const authStore = useAuthStore()
      authStore.token = '12|tok'
      authStore.user = { id: 1, role_name: 'Restarter' }

      authMiddleware(route({ auth: true, role: 'Administrator' }), route())

      expect(navigateToMock).toHaveBeenCalledWith('/forbidden')
    })

    it('does not skip checks for a known user even if the flag is stale', () => {
      setOffline({ sessionPending: true })
      const authStore = useAuthStore()
      authStore.token = '12|tok'
      authStore.user = { id: 1, role_name: 'Restarter' }

      authMiddleware(route({ auth: true, role: 'Administrator' }), route())

      expect(navigateToMock).toHaveBeenCalledWith('/forbidden')
    })
  })

  describe('layer off', () => {
    it('a null user with no layer still reaches the role check', () => {
      setOffline(null)
      const authStore = useAuthStore()
      authStore.token = 'tok-1'
      authStore.user = null

      authMiddleware(route({ auth: true, role: 'Administrator' }), route())

      expect(navigateToMock).toHaveBeenCalledWith('/forbidden')
    })
  })
})
