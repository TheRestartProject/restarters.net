import { defineStore } from 'pinia'

let nextId = 1

// A request that got no answer: say so plainly instead of the raw error text.
// The translator is read lazily because unit tests (and very early start-up)
// have no i18n instance.
function offlineMessage() {
  const t = useNuxtApp()?.$i18n?.t

  return (
    (typeof t === 'function' && t('client.offline.needs_connection')) ||
    'No connection. This needs the internet.'
  )
}

/**
 * Minimal toast queue for API-error surfacing (design.md §6 composables/
 * useToast()). Deliberately not tied to bootstrap-vue-next's own useToast()
 * composable (which requires a live <BApp> setup() context and is awkward to
 * unit test) - a plain Pinia store keeps the "what to show" logic trivially
 * testable, and a small ToastContainer component (built alongside the navbar
 * shell) can render `toasts` through BToast/BApp later.
 */
export const useToastStore = defineStore('toast', {
  state: () => ({
    toasts: [],
  }),

  actions: {
    push({ message, variant = 'info', timeout = 5000 }) {
      const id = nextId++
      this.toasts.push({ id, message, variant, timeout })
      return id
    },

    // Surfaces an APIError (or any {message}-shaped error, or a plain
    // string) as a danger toast. Falls back to a generic message so a
    // network failure / unexpected shape never renders "undefined".
    error(errorOrMessage) {
      if (errorOrMessage?.offline === true) {
        return this.push({ message: offlineMessage(), variant: 'danger' })
      }

      const message =
        (typeof errorOrMessage === 'string' && errorOrMessage) ||
        errorOrMessage?.data?.message ||
        errorOrMessage?.message ||
        'Something went wrong. Please try again.'

      return this.push({ message, variant: 'danger' })
    },

    // Shows a toast, or replaces the text of the one already on screen under
    // the same key (a counting message such as "3 saved on this phone").
    upsert(key, message, variant = 'info') {
      const existing = this.toasts.find((toast) => toast.key === key)

      if (existing) {
        existing.message = message
        existing.variant = variant

        return existing.id
      }

      const id = this.push({ message, variant })
      const added = this.toasts.find((toast) => toast.id === id)
      added.key = key

      return id
    },

    success(message) {
      return this.push({ message, variant: 'success' })
    },

    dismiss(id) {
      this.toasts = this.toasts.filter((toast) => toast.id !== id)
    },

    clear() {
      this.toasts = []
    },
  },
})
