import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_BATCH,
  configureUsageLog,
  describeForm,
  describeTarget,
  filledFields,
  flush,
  forget,
  getSessionId,
  linkPath,
  record,
  routePattern,
  usageHeaders,
} from '../../app/utils/usageLog.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let active
let fetchMock

// A stand-in for router.resolve(): the client's routes, each as Nuxt names its path.
const ROUTES = [
  [/^\/group\/view\/[^/]+$/, '/group/view/:id()'],
  [/^\/party\/invite\/[^/]+$/, '/party/invite/:code()'],
  [/^\/group\/invite\/[^/]+$/, '/group/invite/:code()'],
  [/^\/profile\/[^/]+$/, '/profile/:id()'],
]

function resolveRoute(path) {
  const route = ROUTES.find(([pattern]) => pattern.test(path))
  return { matched: route ? [{ path: route[1] }] : [] }
}

beforeEach(() => {
  active = true
  fetchMock = vi.fn(() => Promise.resolve({ ok: true }))
  vi.stubGlobal('fetch', fetchMock)
  configureUsageLog({ apiBase: 'https://example.test', active: () => active, getToken: () => 'tok', resolveRoute })
  forget()
  document.body.innerHTML = ''
})

afterEach(() => {
  forget()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function sentEvents() {
  return fetchMock.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
}

describe('utils/usageLog - consent and session id', () => {
  it('sends no header and records nothing while inactive', () => {
    active = false

    expect(usageHeaders()).toEqual({})

    record({ type: 'page_view', page: '/' })
    flush()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('adds the session id header while active, keeping one id for the tab', () => {
    const headers = usageHeaders()

    expect(headers['X-Session-ID']).toMatch(UUID)
    expect(usageHeaders()['X-Session-ID']).toBe(headers['X-Session-ID'])
    expect(sessionStorage.getItem('restarters_usage_session')).toBe(headers['X-Session-ID'])
  })

  it('forgets the queue and the session id when consent is withdrawn', () => {
    const before = getSessionId()
    record({ type: 'page_view', page: '/' })

    forget()
    flush()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('restarters_usage_session')).toBeNull()
    expect(getSessionId()).not.toBe(before)
  })

  it('drops queued events if consent goes before they are sent', () => {
    record({ type: 'page_view', page: '/' })
    active = false
    flush()

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('utils/usageLog - consent given or withdrawn in another tab', () => {
  function setConsentCookie(analytics) {
    const value = { necessary: true, performace: true, analytics, marketing: false, v: 2 }
    document.cookie = `gdprcookienotice=${encodeURIComponent(JSON.stringify(value))}; path=/`
  }

  afterEach(() => {
    document.cookie = 'gdprcookienotice=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
  })

  it('stops the header, recording and sending as soon as another tab says No', async () => {
    vi.resetModules()
    const { analyticsConsentNow } = await import('../../app/composables/useCookieConsent.js')
    setConsentCookie(true)
    configureUsageLog({ active: () => analyticsConsentNow() })

    expect(usageHeaders()['X-Session-ID']).toMatch(UUID)
    record({ type: 'page_view', page: '/' })

    // Another tab says No: no event to this tab, only the cookie changes.
    setConsentCookie(false)

    expect(usageHeaders()).toEqual({})
    record({ type: 'page_view', page: '/dashboard' })
    flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('starts once another tab says Yes', async () => {
    vi.resetModules()
    const { analyticsConsentNow } = await import('../../app/composables/useCookieConsent.js')
    configureUsageLog({ active: () => analyticsConsentNow() })
    expect(usageHeaders()).toEqual({})

    setConsentCookie(true)

    expect(usageHeaders()['X-Session-ID']).toMatch(UUID)
  })
})

describe('utils/usageLog - sending', () => {
  it('sends queued events in one batch after a pause, with session id and token', () => {
    vi.useFakeTimers()

    record({ type: 'page_view', page: '/dashboard' })
    record({ type: 'click', page: '/dashboard', target: { tag: 'button' } })
    expect(fetchMock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(5000)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://example.test/api/v2/usage/events')
    expect(init.method).toBe('POST')
    expect(init.keepalive).toBe(true)
    expect(init.headers['X-Session-ID']).toBe(getSessionId())
    expect(init.headers.Authorization).toBe('Bearer tok')

    const events = sentEvents()
    expect(events.map((e) => e.type)).toEqual(['page_view', 'click'])
    expect(events[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('sends at once when a batch is full', () => {
    for (let i = 0; i < MAX_BATCH; i++) record({ type: 'page_view', page: '/' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentEvents()).toHaveLength(MAX_BATCH)
  })

  it('never throws when sending fails', () => {
    fetchMock.mockImplementation(() => {
      throw new Error('offline')
    })

    record({ type: 'page_view', page: '/' })

    expect(() => flush()).not.toThrow()
  })
})

describe('utils/usageLog - describing what was done', () => {
  it('uses the route pattern, not the URL', () => {
    expect(routePattern({ matched: [{ path: '/group' }, { path: '/group/view/:id()' }], fullPath: '/group/view/12?x=1' }))
      .toBe('/group/view/:id()')
    expect(routePattern({ matched: [] })).toBeNull()
  })

  it('keeps a link as the route it leads to, or only the host for another site', () => {
    expect(linkPath('/group/view/12?token=abc#top')).toBe('/group/view/:id()')
    expect(linkPath('https://talk.restarters.net/t/some-topic/123')).toBe('external:talk.restarters.net')
    expect(linkPath('mailto:jane@example.org')).toBeNull()
  })

  it('never records an invite code from a link', () => {
    expect(linkPath('/party/invite/Xk29fPq')).toBe('/party/invite/:code()')
    expect(linkPath(`${window.location.origin}/group/invite/abc123def`)).toBe('/group/invite/:code()')
  })

  it("drops a link the app's router does not know", () => {
    expect(linkPath('/group/accept-invite/12/9f8e7d')).toBeNull()

    configureUsageLog({ resolveRoute: null })
    expect(linkPath('/group/view/12')).toBeNull()
  })

  it('describes a clicked button by its test id and tag, without its text', () => {
    // A test id already names the control; the text might be built from data,
    // like the user menu showing the person's name.
    document.body.innerHTML = '<button data-testid="nav-user-menu" id="menu"><span>Jane   Bloggs</span></button>'

    expect(describeTarget(document.querySelector('span'))).toEqual({
      tag: 'button',
      testid: 'nav-user-menu',
      id: 'menu',
      role: null,
      component: null,
      label: null,
      href: null,
    })
  })

  it('labels a button that has no test id by its text', () => {
    document.body.innerHTML = '<button class="btn"><span>Save   group</span></button>'

    expect(describeTarget(document.querySelector('span'))).toMatchObject({ tag: 'button', testid: null, label: 'Save group' })
  })

  it("uses a link's ARIA label and path, never its text", () => {
    document.body.innerHTML =
      '<a href="/group/view/5?x=1">Jane Smith Repair Cafe</a><a href="/profile/7" aria-label="Profile">Jane Smith</a>'
    const [plain, labelled] = document.querySelectorAll('a')

    expect(describeTarget(plain)).toMatchObject({ tag: 'a', label: null, href: '/group/view/:id()' })
    expect(describeTarget(labelled)).toMatchObject({ label: 'Profile', href: '/profile/:id()' })
  })

  it('never takes the text typed into a field', () => {
    document.body.innerHTML = '<input id="email" name="email" type="email" value="jane@example.org">'

    const described = describeTarget(document.querySelector('input'))

    expect(described).toMatchObject({ tag: 'input', id: 'email', label: null })
    expect(JSON.stringify(described)).not.toContain('jane@')
  })

  it('ignores clicks on things that are not interactive', () => {
    document.body.innerHTML = '<div><p>Some text</p></div>'

    expect(describeTarget(document.querySelector('p'))).toBeNull()
  })

  it('lists the names of filled fields only, never values or passwords', () => {
    document.body.innerHTML = `
      <form data-testid="register-form" name="register">
        <input name="name" value="Jane">
        <input name="town" value="   ">
        <input id="email" type="email" value="jane@example.org">
        <input name="password" type="password" value="hunter2">
        <input name="token" type="hidden" value="abc">
        <input name="consent" type="checkbox" checked>
        <input name="newsletter" type="checkbox">
        <select name="country"><option value="">-</option><option value="GB" selected>UK</option></select>
        <textarea name="bio"></textarea>
        <button type="submit" name="go">Go</button>
      </form>`
    const form = document.querySelector('form')

    const fields = filledFields(form)

    expect(fields).toEqual(['name', 'email', 'consent', 'country'])
    expect(JSON.stringify(fields)).not.toMatch(/Jane|jane@|hunter2|abc|GB/)
    expect(describeForm(form)).toEqual({ testid: 'register-form', id: null, name: 'register', component: null })
  })
})
