// Usage logging in the browser (docs/usage-instrumentation-design.md).
//
// Page views, clicks and form submits are queued and sent in batches to
// POST /api/v2/usage/events, which writes them for Grafana Alloy to ship to
// Loki. Nothing is recorded or sent unless active() says so: the server has
// usage logging switched on, and the visitor said yes to analytics on the
// cookie banner (plugins/usage-log.client.ts wires both in).
//
// What is sent: route patterns, an element's tag, id, data-testid, ARIA role
// and Vue component name, button text, link paths, and the NAMES of form
// fields that were filled in. Never what was typed, never a query string.
// The server checks every field again (UsageController), so this file is not
// the only guard.
//
// The same session id goes on every API request (usageHeaders(), via
// BaseAPI), so the server's request log and these events can be joined. It
// lives in sessionStorage: one id per tab, gone when the tab closes.

const SESSION_KEY = 'restarters_usage_session'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const FLUSH_MS = 5000
export const MAX_BATCH = 20
const MAX_QUEUE = 200

// Elements a click is attributed to. A click elsewhere is not recorded.
const INTERACTIVE =
  'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], ' +
  '[role="checkbox"], [role="switch"], input, select, textarea, summary, label'

// Fields whose names are never sent, filled in or not.
const SKIPPED_FIELD_TYPES = new Set(['password', 'hidden', 'submit', 'button', 'reset', 'image'])

let settings = {
  apiBase: '',
  active: () => false,
  getToken: () => null,
}

let queue = []
let timer = null
let sessionId = null

export function configureUsageLog(options) {
  settings = { ...settings, ...options }
}

export function isActive() {
  try {
    return Boolean(settings.active())
  } catch {
    return false
  }
}

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.trunc(Math.random() * 16)
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

export function getSessionId() {
  if (sessionId) return sessionId

  try {
    sessionId = sessionStorage.getItem(SESSION_KEY)
  } catch {
    // Storage blocked: keep the id in memory for this page.
  }

  if (!sessionId || !UUID.test(sessionId)) {
    sessionId = newId()

    try {
      sessionStorage.setItem(SESSION_KEY, sessionId)
    } catch {
      // As above.
    }
  }

  return sessionId
}

// Extra headers for every API request: the session id, only while active.
export function usageHeaders() {
  return isActive() ? { 'X-Session-ID': getSessionId() } : {}
}

export function record(event) {
  if (!isActive()) return

  queue.push({ ...event, at: new Date().toISOString() })

  if (queue.length > MAX_QUEUE) {
    queue.splice(0, queue.length - MAX_QUEUE)
  }

  if (queue.length >= MAX_BATCH) {
    flush()
  } else if (!timer) {
    timer = setTimeout(flush, FLUSH_MS)
  }
}

export function flush() {
  clearTimeout(timer)
  timer = null

  if (!isActive()) {
    queue = []
    return
  }

  while (queue.length) {
    send(queue.splice(0, MAX_BATCH))
  }
}

function send(events) {
  const headers = { 'Content-Type': 'application/json', 'X-Session-ID': getSessionId() }
  const token = settings.getToken?.()

  if (token) headers.Authorization = `Bearer ${token}`

  try {
    // keepalive lets a batch sent as the page closes still arrive. Failures
    // are ignored: losing a few events must never bother the visitor.
    fetch(`${settings.apiBase}/api/v2/usage/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ events }),
      keepalive: true,
    }).catch(() => {})
  } catch {
    // As above.
  }
}

// Consent withdrawn: drop anything queued and the session id.
export function forget() {
  queue = []
  clearTimeout(timer)
  timer = null
  sessionId = null

  try {
    sessionStorage.removeItem(SESSION_KEY)
  } catch {
    // Nothing stored.
  }
}

// The route pattern of a matched route, e.g. /group/view/:id(), so no ids.
export function routePattern(route) {
  const matched = route?.matched || []

  return matched.length ? matched[matched.length - 1].path : null
}

// A link's path without query or fragment; a link off the site is reduced to
// external:<host>.
export function linkPath(href) {
  if (!href || typeof window === 'undefined') return null

  try {
    const url = new URL(href, window.location.origin)

    if (!['http:', 'https:'].includes(url.protocol)) return null
    if (url.origin !== window.location.origin) return `external:${url.hostname}`

    return url.pathname
  } catch {
    return null
  }
}

// MyThing from .../components/MyThing.vue.
function fileComponentName(file) {
  if (typeof file !== 'string' || !file.endsWith('.vue')) return null

  return file.split(/[/\\]/).pop().slice(0, -'.vue'.length) || null
}

function componentName(el) {
  let node = el

  while (node && node !== document.body) {
    const type = node.__vueParentComponent?.type
    const name = type?.name || type?.__name || fileComponentName(type?.__file)

    if (name && !name.startsWith('_') && !/^B[A-Z]/.test(name)) return name

    node = node.parentElement
  }

  return null
}

function isButtonLike(el) {
  const tag = el.tagName.toLowerCase()

  return (
    tag === 'button' ||
    el.getAttribute('role') === 'button' ||
    el.classList.contains('btn') ||
    (tag === 'input' && ['submit', 'button', 'reset'].includes(el.type))
  )
}

// Button text or an ARIA label, only for elements without a data-testid,
// which already says what they are; that keeps out labels built from data,
// like the user menu showing the person's name. Links and fields get only
// their ARIA label or title: a link's text can be a group or person's name,
// and a field's text is what was typed.
function labelOf(el) {
  if (el.dataset.testid) return null

  const explicit = el.getAttribute('aria-label') || el.getAttribute('title')

  if (explicit) return explicit.trim().slice(0, 64)
  if (!isButtonLike(el)) return null

  const text = el.tagName.toLowerCase() === 'input' ? el.value : el.textContent

  return text ? text.replace(/\s+/g, ' ').trim().slice(0, 64) || null : null
}

export function describeTarget(node) {
  const el = node instanceof Element ? node : node?.parentElement

  if (!el?.closest) return null

  const target = el.closest(INTERACTIVE)

  if (!target) return null

  return {
    tag: target.tagName.toLowerCase(),
    testid: target.dataset.testid || null,
    id: target.id || null,
    role: target.getAttribute('role') || null,
    component: componentName(target),
    label: labelOf(target),
    href: target.tagName.toLowerCase() === 'a' ? linkPath(target.getAttribute('href')) : null,
  }
}

export function describeForm(form) {
  return {
    testid: form.dataset.testid || null,
    id: form.id || null,
    name: form.getAttribute('name') || null,
    component: componentName(form),
  }
}

// The names of the fields that were filled in. Values are only looked at to
// tell filled from empty, and are never returned.
export function filledFields(form) {
  const names = []

  for (const field of Array.from(form.elements || [])) {
    const type = (field.type || '').toLowerCase()

    if (SKIPPED_FIELD_TYPES.has(type)) continue

    const name = field.getAttribute('name') || field.id || field.dataset?.testid

    if (!name) continue

    let filled

    if (type === 'checkbox' || type === 'radio') {
      filled = field.checked
    } else if (type === 'file') {
      filled = field.files?.length > 0
    } else {
      filled = typeof field.value === 'string' && field.value.trim() !== ''
    }

    if (filled && !names.includes(name)) names.push(name)
  }

  return names.slice(0, 50)
}
