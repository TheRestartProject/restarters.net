import { defineStore } from 'pinia'
import { useSessionStore } from './session.js'
import { useDevicesStore } from './devices.js'
import { useEventsStore } from './events.js'
import { useThemeStore } from './theme.js'
import { getOffline } from '../offline/runtime.js'
import { clearSession, saveSession, tokenIdOf } from '../offline/sessionCache.js'

// Signing in is a live answer from the server, so the person is confirmed:
// waiting items can be sent, and the groups and events are saved for use
// without signal. Nothing here may stop the sign-in itself.
async function confirmSignIn(token, session) {
  const services = getOffline()

  if (!services || !session?.user?.id) {
    return
  }

  const tokenId = tokenIdOf(token)

  if (tokenId !== null) {
    try {
      await saveSession(services.storage, tokenId, session)
    } catch {
      // The app still works; it just will not open signed in without signal.
    }
  }

  services.confirmSession(session.user.id)
}

/**
 * Auth token + user summary. Only the token is persisted (see
 * pinia-plugin-persistedstate config below) - the user summary is
 * refetched from /api/v2/session on load (design.md §4.4).
 */
export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: null,
    user: null,
  }),

  getters: {
    loggedIn: (state) => !!state.token,
  },

  actions: {
    async login(credentials) {
      const { $api } = useNuxtApp()
      const { data } = await $api.auth.login(credentials)

      this.token = data.token
      this.user = data.user

      // The navbar and role gates render from the session store; refresh it
      // now that requests carry the new token.
      const session = await useSessionStore().fetch()
      await confirmSignIn(this.token, session)

      return data
    },

    async register(payload) {
      const { $api } = useNuxtApp()
      const { data } = await $api.auth.register(payload)

      this.token = data.token
      this.user = data.user

      const session = await useSessionStore().fetch()
      await confirmSignIn(this.token, session)

      return data
    },

    // keepUnsent: items still waiting stay on the phone for this person's next
    // sign-in. Everything saved for reading (groups, events, people) always goes.
    async logout({ keepUnsent = true } = {}) {
      const { $api } = useNuxtApp()
      // Who is leaving, for the layer: the session is gone by the time it runs.
      const leaving = useSessionStore().user?.id ?? null

      // Called with or without a token: without one, the API still clears
      // the wiki's login cookies (the wiki's Logout link comes via /logout).
      try {
        await $api.auth.logout()
      } catch {
        // Already logged out server-side (e.g. expired token) - fine,
        // we're clearing local state regardless.
      }

      this.clear()

      const services = getOffline()

      if (services) {
        try {
          await services.onSignOut({ keepUnsent, userId: leaving })
        } catch {
          // Signed out regardless; what could not be wiped is wiped by the next sign-out.
        }
      }
    },

    async fetchSession() {
      const { $api } = useNuxtApp()
      const { data } = await $api.session.fetch()

      this.user = data.user

      return data
    },

    forgotPassword(payload) {
      const { $api } = useNuxtApp()
      return $api.auth.forgotPassword(payload)
    },

    resetPassword(payload) {
      const { $api } = useNuxtApp()
      return $api.auth.resetPassword(payload)
    },

    // Clears local auth state without calling the API. Used both by
    // logout() and by the API plugin when a /session call comes back 401
    // (design.md §4.4: only /session's 401 means "log me out").
    clear() {
      this.token = null
      this.user = null

      // Nobody is confirmed any more and the saved session belonged to the
      // token that has just gone; items waiting to be sent stay.
      const services = getOffline()

      if (services) {
        services.confirmedUserId = null
        services.sessionPending = false
        // The saved pages and the record of photos not kept are this person's
        // too; the next one to sign in on this phone must not meet them.
        clearSession(services.storage).catch(() => {})
        services.forgetReadingCopies?.()?.catch(() => {})

        // Lists already on screen hold this person's waiting items, which exist
        // nowhere on the server; the next person must read their own.
        useDevicesStore().reset()
        useEventsStore().$patch({
          myEvents: { data: [], loading: false, loaded: false, error: null },
          current: { data: null, loading: false, error: null },
          attendees: { data: { confirmed: [], invited: [] }, loading: false, error: null },
          devices: { data: [], loading: false, error: null },
        })
      }

      // Downgrade the session context to a guest view. Config/flags keep
      // their last values (they are not user-specific).
      const session = useSessionStore()
      session.user = null

      // In the app the site (its colours and logo) was this person's own
      // network; with nobody signed in the app is plain Restarters. On the web
      // the site is the address the browser is on, and stays.
      if (useRuntimeConfig().public?.isApp) {
        session.site = null
        // Said to the look store directly as well: it otherwise hears about
        // the site only once the session has loaded, and a sign-in that has
        // run out is found at start-up, before that. The copy kept for the
        // first paint must not outlive the person either.
        useThemeStore().setSite(null)
      }

      getOffline()?.sessionChanged?.()?.catch?.(() => {})
    },
  },

  persist: {
    pick: ['token'],
  },
})
