import { defineStore } from 'pinia'
import { getOffline } from '../offline/runtime.js'

// How long "All sent." stays on the status bar.
const ALL_SENT_MS = 8000

/**
 * What the status bar shows, first match wins. Returns { kind, count, savedAt }
 * or null when all is well. Pure so every row can be tested on its own.
 */
export function offlineBarState(state, now = Date.now()) {
  // Something waiting is a question about operations; what is said is items.
  const waiting = state.waiting || 0
  const waitingItems = state.waitingItems || 0
  const count = (kind, extra = {}) => ({ kind, count: 0, savedAt: null, ...extra })

  if (state.failed > 0) {
    return count('not-sent', { count: state.failedItems })
  }

  if (state.needsSignIn && waiting > 0) {
    return count('sign-in', { count: waitingItems })
  }

  if (state.needsConsent && waiting > 0) {
    return count('consent', { count: waitingItems })
  }

  if (state.sending) {
    return count('sending', { count: waitingItems })
  }

  if (waiting > 0) {
    return count(state.online ? 'waiting' : 'waiting-no-signal', { count: waitingItems })
  }

  if (state.allSentAt && now - state.allSentAt < ALL_SENT_MS) {
    return count('all-sent')
  }

  if (!state.online && state.notSaved) {
    return count('no-signal-not-saved')
  }

  if (!state.online && state.servedFromCache) {
    return count('no-signal-saved', { savedAt: state.servedFromCache.savedAt })
  }

  if (!state.online) {
    return count('no-signal')
  }

  if (state.unavailable) {
    return count('unavailable')
  }

  return null
}

/**
 * What the offline screens read. The offline layer's modules push their state
 * in through the small actions below; with the layer off nothing ever does and
 * the store stays at rest.
 */
export const useOfflineStore = defineStore('offline', {
  state: () => ({
    enabled: false,
    unavailable: false,
    online: true,
    waiting: 0,
    sending: false,
    failed: 0,
    waitingItems: 0,
    failedItems: 0,
    unsentItems: 0,
    otherUsers: false,
    needsSignIn: false,
    needsConsent: false,
    lastSentAt: null,
    allSentAt: null,
    servedFromCache: null,
    notSaved: false,
    items: [],
    prefetch: { state: 'idle', groups: 0, events: 0, at: null },
    photoAttempts: [],
    // The "Saved on this phone" sheet. Kept here because two things open it:
    // the status bar, and the account menu when there is no bar to press.
    sheetOpen: false,
  }),

  getters: {
    // Recomputed when the state changes; the bar re-evaluates after the 8 s
    // "All sent" window with offlineBarState(store, now) on a timer.
    barState: (state) => offlineBarState(state, Date.now()),
  },

  actions: {
    applySummary(summary = {}) {
      this.waiting = summary.waiting ?? 0
      this.sending = !!summary.sending
      this.failed = summary.failed ?? 0
      this.waitingItems = summary.waitingItems ?? 0
      this.failedItems = summary.failedItems ?? 0
      this.unsentItems = summary.unsentItems ?? 0
      this.otherUsers = !!summary.otherUsers
      this.needsSignIn = !!summary.needsSignIn
      this.needsConsent = !!summary.needsConsent
      this.items = summary.items ?? []

      if (summary.lastSentAt !== undefined) {
        this.lastSentAt = summary.lastSentAt
      }

      if (summary.photoAttempts !== undefined) {
        this.photoAttempts = summary.photoAttempts
      }
    },

    setOnline(online) {
      this.online = !!online
    },

    // Keeps the oldest save time seen on this page: the page is only as fresh
    // as its oldest part.
    noteServedFromCache(savedAt) {
      const current = this.servedFromCache?.savedAt

      if (current === undefined || current === null || savedAt < current) {
        this.servedFromCache = { savedAt }
      }
    },

    noteNotSaved() {
      this.notSaved = true
    },

    clearPageNotes() {
      this.servedFromCache = null
      this.notSaved = false
    },

    markAllSent(now = Date.now()) {
      this.allSentAt = now
      this.lastSentAt = now
    },

    setPrefetch(prefetch) {
      this.prefetch = { ...this.prefetch, ...prefetch }
    },

    setUnavailable() {
      this.unavailable = true
    },

    sendNow() {
      return getOffline()?.sync?.sendNow?.()
    },

    retry(opId) {
      return getOffline()?.sync?.retry?.(opId)
    },

    discard(opId) {
      return getOffline()?.sync?.discard?.(opId)
    },

    refreshSaved() {
      return getOffline()?.prefetch?.refresh?.()
    },

    openSheet() {
      this.sheetOpen = true
    },

    closeSheet() {
      this.sheetOpen = false
    },
  },
})
