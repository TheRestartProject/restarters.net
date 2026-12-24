// Browser side: launching Chromium, signing in, and taking one deterministic
// screenshot. A fresh browser context (so a fresh page, cookies and storage)
// is made per capture.
import { createRequire } from 'node:module'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { API, PASSWORD, USERS, RECORDS } from './shots-config.mjs'

// Instant used when the seeded in-progress event cannot be read.
const FALLBACK_CLOCK = '2026-12-09T13:00:00Z'

// A 1x1 transparent PNG, for every image from a host that is not ours.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

const FREEZE_CSS = `
*, *::before, *::after {
  animation: none !important;
  transition: none !important;
  scroll-behavior: auto !important;
  caret-color: transparent !important;
}`

export function loadPlaywright(clientDir) {
  // playwright-core is not one of the client's own dependencies: an explicit
  // path wins, then the client's modules, then the repository root's.
  const explicit = process.env.THEME_SHOTS_PLAYWRIGHT
  const tries = explicit
    ? [() => createRequire(path.join(path.resolve(explicit), 'x.js'))('.')]
    : []
  for (const dir of [clientDir, path.join(clientDir, '..')]) {
    tries.push(() => createRequire(path.join(dir, 'package.json'))('playwright-core'))
  }
  for (const t of tries) {
    try {
      return t()
    } catch {
      /* try the next place */
    }
  }
  throw new Error('playwright-core not found: run `npm install --no-save playwright-core` in client/, or set THEME_SHOTS_PLAYWRIGHT to the playwright-core folder.')
}

// The newest Chromium in the user's Playwright cache, for when Playwright's own
// default browser (a different revision) is not installed.
function newestCached() {
  const base = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright'))
  if (!existsSync(base)) return null
  const rev = (d) => Number(d.replace(/^\D+/, '')) || 0
  const kinds = [
    ['chromium_headless_shell-', ['chrome-headless-shell-linux64', 'chrome-headless-shell']],
    ['chromium-', ['chrome-linux64', 'chrome']],
  ]
  for (const [prefix, parts] of kinds) {
    const dirs = readdirSync(base).filter((d) => d.startsWith(prefix)).sort((a, b) => rev(b) - rev(a))
    for (const d of dirs) {
      const p = path.join(base, d, ...parts)
      if (existsSync(p) && statSync(p).isFile()) return p
    }
  }
  return null
}

export function findChromium(chromium) {
  const explicit = process.env.THEME_SHOTS_CHROMIUM
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`THEME_SHOTS_CHROMIUM does not exist: ${explicit}`)
    return explicit
  }
  try {
    const own = chromium.executablePath()
    if (own && existsSync(own)) return own
  } catch {
    /* no default for this platform: look in the cache */
  }
  const cached = newestCached()
  if (cached) return cached
  throw new Error('no Chromium found: run `npx playwright-core install chromium`, or set THEME_SHOTS_CHROMIUM to a Chromium executable.')
}

export async function launch(clientDir) {
  const { chromium } = loadPlaywright(clientDir)
  return chromium.launch({
    executablePath: findChromium(chromium),
    args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text', '--hide-scrollbars',
      // Software, single-pass rasterisation: tiled GPU raster and async image
      // scaling can differ by an anti-aliased pixel from one run to the next.
      '--disable-gpu', '--disable-gpu-compositing', '--disable-gpu-rasterization', '--disable-partial-raster', '--disable-threaded-scrolling'],
  })
}

async function apiLogin(email) {
  const res = await fetch(`${API}/api/v2/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  if (!res.ok) throw new Error(`login ${email}: HTTP ${res.status}`)
  return (await res.json()).data.token
}

// One login per user per run; tokens are reused by every capture.
export async function signInOnce(needed) {
  const tokens = {}
  for (const u of needed) tokens[u] = await apiLogin(USERS[u])
  return tokens
}

// The pinned instant: the middle of the live event, so "in progress" is true on that page.
export async function pickClock(token) {
  try {
    const res = await fetch(`${API}/api/v2/events/${RECORDS.eventLive}`, { headers: { accept: 'application/json', authorization: `Bearer ${token}` } })
    const { data } = await res.json()
    const mid = (Date.parse(data.start) + Date.parse(data.end)) / 2
    return new Date(Math.round(mid / 60000) * 60000).toISOString()
  } catch {
    return FALLBACK_CLOCK
  }
}

function cookiesFor(origin, token, banner) {
  const url = origin
  const list = [{ name: 'restarters_locale', value: 'en', url }]
  if (token) list.push({ name: 'auth', value: encodeURIComponent(JSON.stringify({ token })), url })
  if (!banner) {
    const consent = { necessary: true, performace: false, analytics: false, marketing: false, date: '2026-01-01T00:00:00.000Z' }
    list.push({ name: 'gdprcookienotice', value: encodeURIComponent(JSON.stringify(consent)), url })
  }
  return list
}

// Resolves once no request has been in flight for `quiet` ms, or after `cap` ms.
function makeIdleTracker(page) {
  let inflight = 0
  let lastActivity = Date.now()
  const bump = () => { lastActivity = Date.now() }
  page.on('request', () => { inflight++; bump() })
  const done = () => { inflight = Math.max(0, inflight - 1); bump() }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  return async (quiet = 600, cap = 12000) => {
    const start = Date.now()
    while (Date.now() - start < cap) {
      if (inflight === 0 && Date.now() - lastActivity >= quiet) return true
      await page.waitForTimeout(50)
    }
    return false
  }
}

async function settleFonts(page) {
  for (let i = 0; i < 40; i++) {
    const loading = await page.evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].filter((f) => f.status === 'loading').length
    })
    if (!loading) return
    await page.waitForTimeout(100)
  }
}

// Scrolling through the page makes lazy images load; then wait for every image to decode.
async function settleImages(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8))
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y)
      await new Promise((r) => setTimeout(r, 60))
    }
    window.scrollTo(0, 0)
    await Promise.all([...document.images].map((img) => (img.complete && img.naturalWidth ? img.decode().catch(() => {}) : new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); setTimeout(r, 3000) }).then(() => img.decode().catch(() => {})))))
  })
}

// Lazy components (the photo uploader, tables filling in) arrive after the
// network has gone quiet: wait until the document has stopped changing.
async function waitDomQuiet(page, quiet = 600, cap = 10000) {
  await page.evaluate(([q, c]) => new Promise((resolve) => {
    let timer
    const finish = () => { obs.disconnect(); clearTimeout(timer); clearTimeout(hard); resolve() }
    const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(finish, q) })
    obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    timer = setTimeout(finish, q)
    const hard = setTimeout(finish, c)
  }), [quiet, cap])
}

async function waitNoSpinners(page) {
  await page.waitForFunction(() => ![...document.querySelectorAll('.spinner-border, .spinner-grow')].some((e) => e.offsetParent !== null), null, { timeout: 6000 }).catch(() => {})
}

// Where the map pane, tiles and markers are, measured from their own map's
// corner (so scrolling does not count): a string that changes whenever
// Leaflet re-centres or re-sizes.
const mapSignature = (page) => page.evaluate(() => [...document.querySelectorAll('.leaflet-container')].map((c) => {
  const o = c.getBoundingClientRect()
  const parts = [...c.querySelectorAll('.leaflet-map-pane, .leaflet-marker-icon, .leaflet-tile-container')].map((e) => {
    const r = e.getBoundingClientRect()
    return `${e.className}|${r.x - o.x}|${r.y - o.y}|${r.width}|${r.height}`
  })
  return `${o.width}x${o.height}:${parts.join(';')}`
}).join('#'))

// Leaflet re-centres and re-sizes itself as the page lays out, sometimes more
// than a second after the first draw on a busy machine: wait until the map
// pane and every marker have held still for two seconds.
async function settleMaps(page) {
  if (!(await page.locator('.leaflet-container').count())) return
  await page.waitForFunction(() => !document.querySelector('.leaflet-zoom-anim, .leaflet-pan-anim'), null, { timeout: 4000 }).catch(() => {})
  let last = await mapSignature(page)
  let stable = 0
  for (let i = 0; i < 60 && stable < 10; i++) {
    await page.waitForTimeout(200)
    const now = await mapSignature(page)
    stable = now === last ? stable + 1 : 0
    last = now
  }
}

// A spinner still turning means the data has not arrived: the shot would show
// a half-loaded page.
async function stillLoading(page) {
  return page.evaluate(() => [...document.querySelectorAll('.spinner-border, .spinner-grow')].some((e) => e.offsetParent !== null))
}

// Waits for the markers that prove the real page is showing, and throws when
// they are missing. Signed-out pages must NOT show the signed-in navbar.
async function expectContent(page, entry, timeout = 15000) {
  const wait = (selector, what) => page.waitForSelector(selector, { timeout, state: 'attached' }).catch(() => {
    throw new Error(`${what} missing (${selector})`)
  })
  if (entry.user) {
    await wait('[data-testid="app-navbar"]', 'navbar')
    await wait('[data-testid="nav-user-menu"]', 'account menu')
  }
  if (entry.expect) await wait(entry.expect, 'page content')
}

// Takes one screenshot. Returns 'skip' when the state does not exist at this viewport.
export async function captureOne(browser, job, env) {
  const { entry, viewport, origin, tokens, clock, outFile } = env
  const context = await browser.newContext({
    viewport: { width: viewport.w, height: viewport.h },
    deviceScaleFactor: 1,
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    reducedMotion: 'reduce',
    colorScheme: 'light',
    serviceWorkers: 'block',
  })
  try {
    await context.addCookies(cookiesFor(origin, entry.user ? tokens[entry.user] : null, !!entry.banner))

    // Nothing may depend on the internet: every non-local image gets a pixel, anything else an empty answer.
    await context.route(/^(?!https?:\/\/(localhost|127\.0\.0\.1)[:/]).*/, (route) => {
      const url = route.request().url()
      if (!/^https?:/.test(url)) return route.continue()
      if (route.request().resourceType() === 'image') return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
      return route.fulfill({ status: 204, body: '' })
    })

    const page = await context.newPage()
    await page.clock.setFixedTime(new Date(clock))
    await page.addInitScript((css) => {
      const add = () => {
        const s = document.createElement('style')
        s.textContent = css
        ;(document.head || document.documentElement).appendChild(s)
      }
      if (document.head) add()
      else document.addEventListener('DOMContentLoaded', add)
    }, FREEZE_CSS)
    const idle = makeIdleTracker(page)

    // Anything that went wrong while the page loaded. A page that rendered the
    // app's own error screen after a failed script download looks like a page
    // to the pixel comparison, so these are collected and checked at the end.
    const problems = []
    page.on('pageerror', (e) => problems.push(`page error: ${String(e.message || e).split('\n')[0]}`))
    page.on('requestfailed', (r) => {
      if (r.url().startsWith(origin)) problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`)
    })
    page.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`)
    })

    await page.goto(origin + entry.path, { waitUntil: 'load' })
    // The real content must arrive: a signed-in page needs the navbar and the
    // account menu, and every page its own marker. No swallowed timeout here.
    await expectContent(page, entry)
    await idle()
    await waitNoSpinners(page)
    await idle()

    if (entry.act) {
      const r = await entry.act(page)
      if (r === 'skip') return 'skip'
      await idle(500, 6000)
      await waitNoSpinners(page)
    }

    await waitDomQuiet(page)
    await settleFonts(page)
    await settleImages(page)
    await settleMaps(page)
    await idle(400, 6000)
    await waitDomQuiet(page, 400, 6000)
    await settleFonts(page)
    if (!entry.keepFocus) await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur())
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.waitForTimeout(150)

    await expectContent(page, entry, 2000)
    const errorScreen = await page.evaluate(() => {
      const t = document.body ? document.body.innerText : ''
      if (document.querySelector('#__nuxt-error')) return '#__nuxt-error'
      return ['Internal Server Error', 'Failed to fetch dynamically imported module'].find((m) => t.includes(m)) || ''
    })
    if (errorScreen) throw new Error(`the app showed its error page (${errorScreen})${problems.length ? `: ${problems[0]}` : ''}`)
    if (problems.length) throw new Error(problems[0])

    // A full-page screenshot resizes the window, and Leaflet re-centres its
    // map when that happens, at a moment that varies from run to run. Do the
    // resize here, once, and let the page settle at its final size.
    for (let i = 0; i < 3; i++) {
      const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight))
      if (height === (page.viewportSize() || {}).height) break
      await page.setViewportSize({ width: viewport.w, height: Math.max(viewport.h, height) })
      await page.waitForTimeout(100)
      await waitDomQuiet(page, 300, 4000)
      await settleMaps(page)
    }
    await page.evaluate(() => window.scrollTo(0, 0))
    if (await stillLoading(page)) throw new Error('the page was still loading (a spinner is showing)')

    await mkdir(path.dirname(outFile), { recursive: true })
    const mapBefore = await mapSignature(page)
    await page.screenshot({ path: outFile, fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css' })
    if ((await mapSignature(page)) !== mapBefore) throw new Error(`the map moved while the screenshot was taken ${mapBefore}  =>  ${await mapSignature(page)}`)
    return 'ok'
  } finally {
    await context.close()
  }
}
