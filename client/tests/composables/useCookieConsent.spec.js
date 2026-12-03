import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// What another tab does: write the consent cookie directly.
function setCookieFromAnotherTab(analytics) {
  const value = { necessary: true, performace: true, analytics, marketing: false, v: 2, date: new Date().toISOString() }
  document.cookie = `gdprcookienotice=${encodeURIComponent(JSON.stringify(value))}; path=/`
}

// A fresh copy of the composable, as on page load, reading the cookie as it is now.
async function freshConsent() {
  vi.resetModules()
  return import('../../app/composables/useCookieConsent.js')
}

describe('composables/useCookieConsent - across tabs', () => {
  beforeEach(() => {
    document.cookie = 'gdprcookienotice=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('takes a No from another tab when this tab comes back into view', async () => {
    setCookieFromAnotherTab(true)
    const { useCookieConsent } = await freshConsent()
    const { analyticsEnabled } = useCookieConsent()
    expect(analyticsEnabled.value).toBe(true)

    setCookieFromAnotherTab(false)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))

    expect(analyticsEnabled.value).toBe(false)
  })

  it('takes a Yes from another tab when this tab gets focus', async () => {
    const { useCookieConsent } = await freshConsent()
    const { analyticsEnabled, decided } = useCookieConsent()
    expect(decided.value).toBe(false)

    setCookieFromAnotherTab(true)
    window.dispatchEvent(new Event('focus'))

    expect(analyticsEnabled.value).toBe(true)
    // The banner goes too.
    expect(decided.value).toBe(true)
  })

  it('reads the cookie afresh for analyticsConsentNow(), without waiting for focus', async () => {
    setCookieFromAnotherTab(true)
    const { analyticsConsentNow } = await freshConsent()
    expect(analyticsConsentNow()).toBe(true)

    setCookieFromAnotherTab(false)

    expect(analyticsConsentNow()).toBe(false)
  })

  it('keeps the banner open after reopen(), whatever a re-read finds', async () => {
    setCookieFromAnotherTab(true)
    const { useCookieConsent, analyticsConsentNow } = await freshConsent()
    const { decided, reopen, answer } = useCookieConsent()

    reopen()
    window.dispatchEvent(new Event('focus'))

    expect(decided.value).toBe(false)
    expect(analyticsConsentNow()).toBe(false)

    answer(true)
    expect(decided.value).toBe(true)
    expect(analyticsConsentNow()).toBe(true)
  })
})
