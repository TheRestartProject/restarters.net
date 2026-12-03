import { computed, ref } from 'vue'

// Per-category cookie consent, matching develop's gdpr-cookie-notice.
//
// develop stores a JSON cookie (public/js/gdpr-cookie-notice.js's
// acceptCookies) holding {date, necessary, performace, analytics, marketing},
// defaulting marketing to false and everything else to true, and the rest of
// the legacy site reads it back: header.blade.php computes
// window.restarters.analyticsCookieEnabled from
// Cookies.getJSON('gdprcookienotice'), which app.js then uses to decide
// whether to load Matomo and Sentry.
//
// This previously recorded a single all-or-nothing `accepted` boolean in
// localStorage, so a visitor had no way to decline analytics while keeping the
// site working - "Cookie settings" simply navigated to the policy article.
// That is a consent gap, not a styling one.
//
// A cookie, not localStorage, and deliberately develop's cookie name and key
// spellings - including "performace", which is misspelled in develop. Renaming
// it would silently discard the stored preference of every visitor who set one
// on the legacy site, and would not be read by the retained Blade widgets.
const COOKIE = 'gdprcookienotice'

export const COOKIE_CATEGORIES = ['performace', 'analytics', 'marketing']

// Version 2 records an explicit yes or no to analytics, which turns usage
// logging on or off (plugins/usage-log.client.ts). Older cookies came from an
// OK button that switched analytics on without asking, so they count as
// undecided and the banner asks again. The other categories keep whatever an
// older cookie said.
export const CONSENT_VERSION = 2

// Defaults for the categories that are not asked about on the banner.
const DEFAULTS = { necessary: true, performace: true, marketing: false }

function readCookie() {
  if (typeof document === 'undefined') return null

  const match = document.cookie.split('; ').find((row) => row.startsWith(`${COOKIE}=`))
  if (!match) return null

  try {
    return JSON.parse(decodeURIComponent(match.slice(COOKIE.length + 1)))
  } catch {
    return null
  }
}

function writeCookie(value) {
  if (typeof document === 'undefined') return

  // A year, matching develop's config.expiration of 365 days.
  const expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString()
  document.cookie =
    `${COOKIE}=${encodeURIComponent(JSON.stringify(value))}; expires=${expires}; path=/; SameSite=Lax`
}

function answeredAnalytics(value) {
  return Boolean(value) && value.v >= CONSENT_VERSION && typeof value.analytics === 'boolean'
}

// The cookie as last read. Another tab can change it, so it is read again
// whenever this tab comes to the front (below), and analyticsConsentNow()
// reads it afresh each time it is asked.
const stored = ref(readCookie())

// Set by reopen() until the visitor answers again: the banner shows, and
// analytics is off meanwhile.
const reopened = ref(false)

function analyticsOn(value) {
  return !reopened.value && answeredAnalytics(value) && value.analytics === true
}

// Read the cookie again, as another tab may have answered since.
export function refreshConsent() {
  const value = readCookie()

  if (JSON.stringify(value) !== JSON.stringify(stored.value)) stored.value = value
}

// Whether analytics is on, from a fresh read of the cookie. Usage logging asks
// this before recording, sending or adding its header, so a No in another tab
// stops it at once rather than when this tab next looks.
export function analyticsConsentNow() {
  refreshConsent()

  return analyticsOn(stored.value)
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', refreshConsent)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshConsent()
  })
}

export function useCookieConsent() {
  // Never show the banner during SSR/prerender - there is no cookie to read.
  const decided = computed(() => typeof document === 'undefined' || (!reopened.value && answeredAnalytics(stored.value)))

  // What the settings dialog starts from. analytics is null until the visitor
  // has answered (or after reopen()), so neither answer is chosen for them.
  const choices = computed(() => ({
    ...DEFAULTS,
    ...stored.value,
    analytics: !reopened.value && answeredAnalytics(stored.value) ? stored.value.analytics : null,
  }))

  function persist(value) {
    const next = { ...value, necessary: true, v: CONSENT_VERSION, date: new Date().toISOString() }
    writeCookie(next)
    stored.value = next
    reopened.value = false
  }

  // The banner's Yes and No buttons.
  function answer(analytics) {
    persist({ ...DEFAULTS, ...stored.value, analytics: analytics === true })
  }

  // The settings dialog's Save, which needs an answer to analytics.
  function save(selection) {
    if (typeof selection.analytics !== 'boolean') return false

    persist({ ...DEFAULTS, ...selection })

    return true
  }

  // The cookie policy's "cookie settings" link: ask again. The stored cookie
  // stays until the visitor answers.
  function reopen() {
    refreshConsent()
    reopened.value = true
  }

  // What the rest of the app gates analytics on, replacing develop's
  // window.restarters.analyticsCookieEnabled: only an explicit yes.
  const analyticsEnabled = computed(() => analyticsOn(stored.value))

  return { decided, choices, answer, save, reopen, analyticsEnabled }
}
