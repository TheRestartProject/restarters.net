// What gets photographed. Each entry: name, path, user (null = signed out),
// banner (leave the cookie banner showing), and an optional `act(page, ctx)`
// that puts the page into a state. `act` may return 'skip' when the state does
// not exist at the current viewport (recorded, not a failure).
// Record ids come from shots-config.mjs; page names follow the ids.
import { RECORDS } from './shots-config.mjs'

export const VIEWPORTS = [
  { w: 1440, h: 900 },
  { w: 768, h: 1024 },
  { w: 412, h: 915 },
  { w: 360, h: 780 },
]

const slug = (p) => (p === '/' ? 'home' : p.replace(/^\//, '').replace(/\//g, '-'))
// `expect` is a selector that only the real page content satisfies. Signed-in
// pages must also show the navbar and account menu, so a rejected token (which
// renders the sign-in form) or an app that never mounted cannot pass as a page.
const plain = (path, user, expect = 'h1') => ({ name: slug(path), path, user, expect })

async function visible(page, selector) {
  const loc = page.locator(selector)
  const n = await loc.count()
  for (let i = 0; i < n; i++) {
    if (await loc.nth(i).isVisible()) return loc.nth(i)
  }
  return null
}

async function need(page, selector, what) {
  // Wait for it to show: the page may still be filling in after the idle check.
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const loc = await visible(page, selector)
    if (loc) return loc
    await page.waitForTimeout(150)
  }
  throw new Error(`${what} not visible (${selector})`)
}

const { group, eventLive, eventPast, eventNext, network } = RECORDS

export const PAGES = [
  // Signed out
  plain('/', null),
  plain('/login', null, 'form input'),
  plain('/user/register', null, 'form input'),
  plain('/user/recover', null),
  plain('/about/cookie-policy', null),

  // Signed in as the host
  ...[
    '/dashboard', '/group', '/group/map', `/group/view/${group}`, `/group/edit/${group}`, '/party',
    `/party/view/${eventLive}`, `/party/view/${eventPast}`, `/party/view/${eventNext}`, '/party/create', `/party/edit/${eventNext}`,
    '/fixometer', '/device/search', '/profile/edit', '/notifications',
  ].map((p) => plain(p, 'host', p === '/party' ? '[data-testid^="event-card-"]' : 'h1')),
  // The profile page has no heading: its owner's name is the proof.
  plain('/profile', 'host', 'text=Hana Host'),

  // Signed in as the admin
  ...[`/networks/${network}`, '/networks', '/user/all', '/brands', '/category', '/skills', '/tags', '/role'].map((p) => plain(p, 'admin')),

  // Scripted states
  { name: 'state-cookie-banner', path: '/login', user: null, banner: true, expect: 'form input' },
  {
    name: 'state-account-menu',
    path: '/dashboard',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '[data-testid="nav-user-menu"]', 'account menu button')).click()
      await need(page, '#account-nav.show', 'open account menu')
    },
  },
  {
    // The Account tab holds password, language, appearance and delete-account panels; the default tab shows none of them.
    name: 'state-profile-account-tab',
    path: '/profile/edit',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '[data-testid="profile-tab-nav-account"]', 'Account tab')).click()
      await need(page, '[data-testid="profile-tab-panel-account"]', 'Account panel')
    },
  },
  {
    // The same tab with the Appearance panel (new, no BASE counterpart) taken out of the page: whatever else differs from BASE shows here.
    name: 'state-profile-account-tab-without-appearance',
    path: '/profile/edit',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '[data-testid="profile-tab-nav-account"]', 'Account tab')).click()
      await need(page, '[data-testid="profile-tab-panel-account"]', 'Account panel')
      await page.evaluate(() => document.querySelectorAll('[data-testid="appearance-tab"]').forEach((el) => el.remove()))
    },
  },
  {
    // The group edit page with the Look card (new, no BASE counterpart) taken out of the page: whatever else differs from BASE shows here.
    name: 'state-group-edit-without-look-card',
    path: `/group/edit/${group}`,
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await page.evaluate(() => document.querySelectorAll('[data-testid^="look-card-"]').forEach((el) => el.remove()))
    },
  },
  {
    name: 'state-confirm-modal',
    path: `/party/view/${eventLive}`,
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '[data-testid^="event-attendee-remove-"]:not([data-testid*="confirm"]):not([data-testid*="modal"])', 'attendee remove button')).click()
      await need(page, '[data-testid="event-attendee-remove-modal"]', 'confirm modal')
    },
  },
  {
    name: 'state-item-form-error',
    path: `/party/view/${eventLive}`,
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      // Below md the item tables sit in sections that start collapsed: the
      // "Items at this event" section, then the powered one inside it.
      if (!(await visible(page, '[data-testid^="add-powered-device-"]'))) {
        await (await need(page, '[data-testid="event-devices"] [data-testid="collapsible-header"], [data-testid="event-devices"] ~ * [data-testid="collapsible-header"]', 'items header')).click()
      }
      if (!(await visible(page, '[data-testid^="add-powered-device-"]'))) {
        await (await need(page, '[data-testid="event-devices-powered-mobile"] [data-testid="collapsible-header"]', 'powered items header')).click()
      }
      await (await need(page, '[data-testid^="add-powered-device-"]', 'add item button')).click()
      await (await need(page, '[data-testid="device-form-submit"]', 'item form submit')).click()
      await need(page, '.is-invalid, .invalid-feedback.d-block, [data-testid$="-error"]', 'validation error')
    },
  },
  {
    name: 'state-input-focused',
    path: '/login',
    user: null,
    keepFocus: true,
    expect: 'form input',
    act: async (page) => {
      // Keyboard focus, so :focus-visible rules apply as they do for a real visitor.
      await (await need(page, 'form input', 'first form input')).focus()
    },
  },
  {
    name: 'state-button-hover-main',
    path: '/profile/edit',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '.btn-primary', 'main button')).hover()
    },
  },
  {
    name: 'state-button-hover-secondary',
    path: '/profile/edit',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '.btn-secondary, .btn-outline-secondary, .btn-outline-dark, .btn-white', 'secondary button')).hover()
    },
  },
  {
    name: 'state-language-menu',
    path: '/dashboard',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      const toggle = await need(page, '[data-testid="locale-toggle"]', 'language toggle')
      await toggle.scrollIntoViewIfNeeded()
      await toggle.click()
      await need(page, '[data-testid="locale-menu"]', 'language menu')
    },
  },
  {
    name: 'state-date-picker',
    path: '/party/create',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      const input = await visible(page, '.mx-datepicker input')
      if (!input) return 'skip' // the form shows a native date input below lg
      await input.click()
      await need(page, '.mx-datepicker-popup', 'date picker popup')
    },
  },
  {
    name: 'state-link-hover',
    path: '/user/all',
    user: 'admin',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, 'tbody tr a', 'link in a table')).hover()
    },
  },
  {
    name: 'state-nav-hover',
    path: '/dashboard',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      const item = await visible(page, '[data-testid="app-navbar"] a:not([data-testid="nav-logo"])')
      if (!item) return 'skip' // the navigation is folded away on narrow screens
      await item.hover()
    },
  },
  {
    name: 'state-dropdown-item-hover',
    path: '/dashboard',
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '[data-testid="nav-user-menu"]', 'account menu button')).click()
      await need(page, '#account-nav.show', 'open account menu')
      const items = page.locator('#account-nav a, #account-nav button')
      const n = await items.count()
      let seen = 0
      for (let i = 0; i < n; i++) {
        if (await items.nth(i).isVisible()) {
          // The second entry, so the hover is not the first-child default.
          if (++seen === 2) return void (await items.nth(i).hover())
        }
      }
      throw new Error('fewer than two visible account menu entries')
    },
  },
  {
    name: 'state-table-row-hover',
    path: '/user/all',
    user: 'admin',
    expect: 'h1',
    act: async (page) => {
      // A corner of the row, clear of the links inside it.
      await page.locator('tbody tr').nth(1).hover({ position: { x: 2, y: 2 } })
    },
  },
  {
    name: 'state-tab-hover',
    path: `/party/view/${eventPast}`,
    user: 'host',
    expect: 'h1',
    act: async (page) => {
      await (await need(page, '.nav-tabs .nav-link:not(.active)', 'inactive tab')).hover()
    },
  },
  { name: 'no-such-page', path: '/no-such-page', user: null, expect: 'h1:text-is("404")' },
]
