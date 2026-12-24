import { defineStore } from 'pinia'
import { useAuthStore } from './auth.js'

/**
 * GET /api/v2/session - the single client-bootstrap call (design.md §4.4 /
 * §6): user, server config and feature flags in one shape.
 */
export const useSessionStore = defineStore('session', {
  state: () => ({
    user: null,
    config: null,
    flags: null,
    // The network whose site this is (repairtogether.restarters.net etc.):
    // its logo, default language and whether it offers the newsletter.
    site: null,
    loaded: false,
  }),

  actions: {
    async fetch() {
      const { $api } = useNuxtApp()
      const { data } = await $api.session.fetch()

      this.restore(data)

      return data
    },

    // Applies a session payload: the answer just fetched, or a saved copy
    // used when the app starts without signal.
    restore(data) {
      this.user = data.user
      this.config = data.config
      this.flags = data.flags
      this.site = data.site ?? null
      this.loaded = true

      // Keep the auth store's user summary in step with the session's
      // authoritative view (design.md §4.4).
      const authStore = useAuthStore()
      authStore.user = data.user
    },

    // Dismisses the onboarding modal (design.md §6.2 task brief: session
    // flags.onboarding). Flips the flag immediately so the modal closes
    // regardless of the API call's outcome - POST
    // /api/v2/users/me/onboarding-complete is implemented server-side, but
    // a transient failure here still must not trap the user behind the
    // modal, so this stays best-effort.
    async dismissOnboarding() {
      if (this.flags) {
        this.flags.onboarding = false
      }

      const { $api } = useNuxtApp()

      try {
        await $api.user.dismissOnboarding()
      } catch {
        // Best-effort - see comment above.
      }
    },

    // Persists the UI locale to the account (PATCH /api/v2/session -
    // SessionController@patchSessionv2 writes it to the same `users.language`
    // column LanguageTab.vue's account-language preference uses - design.md
    // §7). Auth-required server-side; callers (LocaleSwitcher.vue) only
    // invoke this when logged in. Does not flip @nuxtjs/i18n's locale
    // itself - that already happened client-side before this is called.
    async saveLocale(locale) {
      const { $api } = useNuxtApp()
      const { data } = await $api.session.save({ locale })

      this.user = data.user
      this.config = data.config
      this.flags = data.flags
      // The site block (theme, logo) comes with every session payload; keep
      // what we have only if a reply ever leaves it out.
      this.site = data.site ?? this.site

      const authStore = useAuthStore()
      authStore.user = data.user

      return data
    },
  },
})
