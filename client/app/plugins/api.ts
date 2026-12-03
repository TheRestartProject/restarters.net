import createApi from '../api/index.js'
import { useAuthStore } from '../stores/auth.js'
import { useToastStore } from '../stores/toast.js'

/**
 * Provides $api - one instance of each resource class (see app/api/), all
 * sharing the runtime config base URL plus live token/locale getters so a
 * single instance can be reused for the whole app session.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const runtimeConfig = useRuntimeConfig()

  const api = createApi({
    base: runtimeConfig.public.apiBase,
    getToken: () => useAuthStore().token,
    getLocale: () => nuxtApp.$i18n?.locale?.value,
    onUnauthorized: () => useAuthStore().clear(),
    // The API refused an action until the email address is confirmed. Pages
    // report failures in their own ways (often a generic "could not save"),
    // so say why here, and make sure the confirm banner is showing.
    onEmailUnconfirmed: (data: { message?: string }) => {
      const authStore = useAuthStore()
      if (authStore.user) {
        authStore.user = { ...authStore.user, email_confirmed: false }
      }
      if (data?.message) {
        useToastStore().push({ message: data.message, variant: 'warning', timeout: 10000 })
      }
    },
  })

  return {
    provide: {
      api,
    },
  }
})
