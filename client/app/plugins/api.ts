import createApi, { createRawApi } from '../api/index.js'
import { useAuthStore } from '../stores/auth.js'
import { getOffline } from '../offline/runtime.js'

/**
 * Provides $api - one instance of each resource class (see app/api/), all
 * sharing the runtime config base URL plus live token/locale getters so a
 * single instance can be reused for the whole app session.
 *
 * $rawApi is the same instances without the offline layer's wrapper: the
 * layer's own sender uses it, so what it sends is never queued again.
 */
export default defineNuxtPlugin({
  name: 'api',
  setup(nuxtApp) {
    const runtimeConfig = useRuntimeConfig()

    const config = {
      base: runtimeConfig.public.apiBase,
      getToken: () => useAuthStore().token,
      getLocale: () => nuxtApp.$i18n?.locale?.value,
      onUnauthorized: () => useAuthStore().clear(),
      offline: () => getOffline(),
    }
    const rawApi = createRawApi(config)
    const api = createApi(config, rawApi)

    return {
      provide: {
        api,
        rawApi,
      },
    }
  },
})
