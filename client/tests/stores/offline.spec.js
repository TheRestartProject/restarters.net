import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setOffline } from '../../app/offline/runtime.js'
import { offlineBarState, useOfflineStore } from '../../app/stores/offline.js'

const NOW = 1_000_000
const base = {
  enabled: true, unavailable: false, online: true, waiting: 0, sending: false, failed: 0, waitingItems: 0, failedItems: 0, unsentItems: 0,
  needsSignIn: false, needsConsent: false, allSentAt: null, servedFromCache: null, notSaved: false,
}
const bar = (over) => offlineBarState({ ...base, ...over }, NOW)

describe('the sheet', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('is closed until something opens it, from the bar or from the account menu', () => {
    const store = useOfflineStore()
    expect(store.sheetOpen).toBe(false)

    store.openSheet()
    expect(store.sheetOpen).toBe(true)

    store.closeSheet()
    expect(store.sheetOpen).toBe(false)
  })
})

describe('offlineBarState', () => {
  it('shows nothing when all is well', () => {
    expect(bar({})).toBeNull()
  })

  it.each([
    ['not-sent', { failed: 3, failedItems: 2 }, 2],
    ['sign-in', { needsSignIn: true, waiting: 5, waitingItems: 3 }, 3],
    ['consent', { needsConsent: true, waiting: 5, waitingItems: 3 }, 3],
    ['sending', { sending: true, waiting: 6, waitingItems: 4 }, 4],
    ['waiting-no-signal', { waiting: 3, waitingItems: 1, online: false }, 1],
    ['waiting', { waiting: 7, waitingItems: 5 }, 5],
    ['all-sent', { allSentAt: NOW - 1000 }, 0],
    ['no-signal-not-saved', { online: false, notSaved: true }, 0],
    ['no-signal-saved', { online: false, servedFromCache: { savedAt: 55 } }, 0],
    ['no-signal', { online: false }, 0],
    ['unavailable', { unavailable: true }, 0],
  ])('row %s', (kind, over, count) => {
    const result = bar(over)
    expect(result.kind).toBe(kind)
    expect(result.count).toBe(count)
  })

  it('carries savedAt for the saved page row', () => {
    expect(bar({ online: false, servedFromCache: { savedAt: 55 } }).savedAt).toBe(55)
  })

  it('not sent beats everything', () => {
    expect(bar({ failed: 1, needsSignIn: true, waiting: 2, sending: true, online: false }).kind).toBe('not-sent')
  })

  it('sign-in beats consent and sending', () => {
    expect(bar({ needsSignIn: true, needsConsent: true, sending: true, waiting: 1 }).kind).toBe('sign-in')
  })

  it('consent beats sending', () => {
    expect(bar({ needsConsent: true, sending: true, waiting: 1 }).kind).toBe('consent')
  })

  it('sign-in and consent need something waiting', () => {
    expect(bar({ needsSignIn: true }) ).toBeNull()
    expect(bar({ needsConsent: true })).toBeNull()
  })

  it('sending beats waiting', () => {
    expect(bar({ sending: true, waiting: 2, online: false }).kind).toBe('sending')
  })

  it('waiting beats all sent and the page notes', () => {
    expect(bar({ waiting: 1, allSentAt: NOW, online: false, notSaved: true }).kind).toBe('waiting-no-signal')
  })

  it('all sent only shows within 8 seconds', () => {
    expect(bar({ allSentAt: NOW - 7999 }).kind).toBe('all-sent')
    expect(bar({ allSentAt: NOW - 8000 })).toBeNull()
  })

  it('all sent beats the no-signal rows', () => {
    expect(bar({ allSentAt: NOW, online: false, notSaved: true }).kind).toBe('all-sent')
  })

  it('not saved beats saved beats plain no signal', () => {
    expect(bar({ online: false, notSaved: true, servedFromCache: { savedAt: 1 } }).kind).toBe('no-signal-not-saved')
    expect(bar({ online: false, servedFromCache: { savedAt: 1 } }).kind).toBe('no-signal-saved')
  })

  it('page notes show nothing while online', () => {
    expect(bar({ notSaved: true, servedFromCache: { savedAt: 1 } })).toBeNull()
  })

  it('no signal beats unavailable', () => {
    expect(bar({ online: false, unavailable: true }).kind).toBe('no-signal')
  })
})

describe('stores/offline', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => setOffline(null))

  it('starts at rest with the documented state', () => {
    const s = useOfflineStore()
    expect(s.$state).toEqual({
      enabled: false, unavailable: false, online: true, waiting: 0, sending: false, failed: 0, waitingItems: 0, failedItems: 0, unsentItems: 0,
      otherUsers: false, needsSignIn: false, needsConsent: false, lastSentAt: null, allSentAt: null,
      servedFromCache: null, notSaved: false, items: [],
      prefetch: { state: 'idle', groups: 0, events: 0, at: null }, photoAttempts: [],
      sheetOpen: false,
    })
    expect(s.barState).toBeNull()
  })

  it('applySummary copies the counts and flags', () => {
    const s = useOfflineStore()
    s.applySummary({ waiting: 2, waitingItems: 1, failedItems: 1, unsentItems: 2, sending: true, failed: 1, otherUsers: true, needsSignIn: true, needsConsent: true, items: [{ id: 'a' }] })
    expect(s).toMatchObject({ waiting: 2, waitingItems: 1, failedItems: 1, unsentItems: 2, sending: true, failed: 1, otherUsers: true, needsSignIn: true, needsConsent: true, items: [{ id: 'a' }] })
  })

  it('setOnline and setUnavailable', () => {
    const s = useOfflineStore()
    s.setOnline(false)
    expect(s.online).toBe(false)
    s.setUnavailable()
    expect(s.unavailable).toBe(true)
  })

  it('keeps the oldest savedAt until the page notes are cleared', () => {
    const s = useOfflineStore()
    s.noteServedFromCache(500)
    s.noteServedFromCache(900)
    expect(s.servedFromCache).toEqual({ savedAt: 500 })
    s.noteServedFromCache(100)
    expect(s.servedFromCache).toEqual({ savedAt: 100 })
    s.noteNotSaved()
    expect(s.notSaved).toBe(true)
    s.clearPageNotes()
    expect(s.servedFromCache).toBeNull()
    expect(s.notSaved).toBe(false)
    s.noteServedFromCache(900)
    expect(s.servedFromCache).toEqual({ savedAt: 900 })
  })

  it('markAllSent stamps both times and the bar says all sent', () => {
    const s = useOfflineStore()
    s.markAllSent(Date.now())
    expect(s.allSentAt).toBe(s.lastSentAt)
    expect(s.barState.kind).toBe('all-sent')
  })

  it('setPrefetch merges', () => {
    const s = useOfflineStore()
    s.setPrefetch({ state: 'done', groups: 2 })
    expect(s.prefetch).toEqual({ state: 'done', groups: 2, events: 0, at: null })
  })

  it('action stubs call the services when it has them', () => {
    const sync = { sendNow: vi.fn(), retry: vi.fn(), discard: vi.fn() }
    const prefetch = { refresh: vi.fn() }
    setOffline({ sync, prefetch })
    const s = useOfflineStore()
    s.sendNow()
    s.retry('op1')
    s.discard('op2')
    s.refreshSaved()
    expect(sync.sendNow).toHaveBeenCalled()
    expect(sync.retry).toHaveBeenCalledWith('op1')
    expect(sync.discard).toHaveBeenCalledWith('op2')
    expect(prefetch.refresh).toHaveBeenCalled()
  })

  it('action stubs do nothing with the layer off or members missing', () => {
    const s = useOfflineStore()
    expect(() => { s.sendNow(); s.retry('x'); s.discard('x'); s.refreshSaved() }).not.toThrow()
    setOffline({})
    expect(() => { s.sendNow(); s.refreshSaved() }).not.toThrow()
  })
})
