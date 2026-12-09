import { defineStore } from 'pinia'

let nextId = 1

// Timers of the messages that hide by themselves, by toast id. A timer handle
// is not data, so it is kept out of the store's state.
const hideTimers = new Map()

function stopTimer(id) {
  clearTimeout(hideTimers.get(id))
  hideTimers.delete(id)
}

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
    push({ message, variant = 'info', timeout = 5000, autoHide = 0 }) {
      const id = nextId++
      this.toasts.push({ id, message, variant, timeout })
      this.hideAfter(id, autoHide)
      return id
    },

    // A message stays until it is closed. One that only repeats what the
    // screen goes on showing can ask to go by itself after `ms`; asking again
    // starts the time again.
    hideAfter(id, ms) {
      stopTimer(id)

      if (ms > 0) {
        hideTimers.set(
          id,
          setTimeout(() => this.dismiss(id), ms),
        )
      }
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
    upsert(key, message, variant = 'info', { autoHide = 0 } = {}) {
      const existing = this.toasts.find((toast) => toast.key === key)

      if (existing) {
        existing.message = message
        existing.variant = variant
        this.hideAfter(existing.id, autoHide)

        return existing.id
      }

      const id = this.push({ message, variant, autoHide })
      const added = this.toasts.find((toast) => toast.id === id)
      added.key = key

      return id
    },

    success(message, { autoHide = 0 } = {}) {
      return this.push({ message, variant: 'success', autoHide })
    },

    dismiss(id) {
      stopTimer(id)
      this.toasts = this.toasts.filter((toast) => toast.id !== id)
    },

    clear() {
      for (const id of [...hideTimers.keys()]) {
        stopTimer(id)
      }

      this.toasts = []
    },
  },
})
