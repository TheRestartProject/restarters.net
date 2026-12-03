// Usage logging in the browser (docs/usage-instrumentation-design.md).
//
// Page views, clicks and form submits are queued and sent in batches to
// POST /api/v2/usage/events, which writes them for Grafana Alloy to ship to
// Loki. Nothing is recorded or sent unless active() says so: the server has
// usage logging switched on, and the visitor said yes to analytics on the
// cookie banner (plugins/usage-log.client.ts wires both in).
//
// What is sent: route patterns, an element's tag, id, data-testid, ARIA role
// and Vue component name, button text, the route a link leads to, the names of form fields
// that were filled in or changed, and what was typed into the fields that
// utils/usageFields.js marks as ones other members or the public can see
// anyway (group, event and repair details) or as non-personal choices. Never passwords, email addresses or
// other private details, never a query string. The server checks every field
// again (UsageController), so this file is not the only guard.
//
// The same session id goes on every API request (usageHeaders(), via
// BaseAPI), so the server's request log and these events can be joined. It
// lives in sessionStorage: one id per tab, gone when the tab closes.

import { VALUE, decide, privateValue } from './usageFields.js'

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
  // The app's router.resolve(path), for recording a link as its route.
  resolveRoute: null,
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

// A link on the site as the route pattern it leads to, e.g.
// /party/invite/:code(), never its path: a path can hold an invite code or
// another key. Null for a link the app's router does not know. A link off the
// site is reduced to external:<host>.
export function linkPath(href) {
  if (!href || typeof window === 'undefined') return null

  try {
    const url = new URL(href, window.location.origin)

    if (!['http:', 'https:'].includes(url.protocol)) return null
    if (url.origin !== window.location.origin) return `external:${url.hostname}`

    return routePattern(settings.resolveRoute?.(url.pathname)) || null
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

// Ids bootstrap-vue-next makes up for a component given none: they change
// between page loads, so they are no use as keys.
const GENERATED_ID = /^(BootstrapVueNext__|__BVID__)/

// The longest value sent for a field.
export const MAX_VALUE = 500

function isEditor(el) {
  return el.getAttribute?.('contenteditable') === 'true'
}

function isCombobox(el) {
  return el.getAttribute?.('role') === 'combobox' && el.hasAttribute('data-value')
}

// The key usage logging records for a field, and that utils/usageFields.js
// classifies: its data-testid, else an id that was not generated, else its
// name. A rich-text editor takes the data-testid on its own root, which
// RichTextEditor.vue marks with data-usage-editor; an editor without one has
// no key, so its text is never recorded under some ancestor's key.
export function fieldKey(el) {
  if (!el?.getAttribute) return null
  if (isEditor(el)) return el.closest('[data-usage-editor]')?.dataset.testid || null

  const testid = el.dataset?.testid

  if (testid) return testid
  if (el.id && !GENERATED_ID.test(el.id)) return el.id

  return el.getAttribute('name') || null
}

// What a field holds, as text: the typed text, the chosen option(s), a ticked
// box's value, a custom picker's data-value, or an editor's text.
function rawValue(el) {
  if (isEditor(el)) return el.innerText || el.textContent || ''
  if (isCombobox(el)) return el.dataset.value || ''

  const type = (el.type || '').toLowerCase()

  if (type === 'checkbox') return el.checked ? (el.value && el.value !== 'on' ? el.value : 'true') : 'false'
  if (type === 'radio') return el.checked ? el.value || 'true' : ''
  if (el.tagName.toLowerCase() === 'select' && el.multiple) {
    return Array.from(el.selectedOptions).map((o) => o.value).join(', ')
  }

  return typeof el.value === 'string' ? el.value : ''
}

function isFilled(el) {
  const type = (el.type || '').toLowerCase()

  if (type === 'checkbox' || type === 'radio') return el.checked
  if (type === 'file') return el.files?.length > 0

  return rawValue(el).trim() !== ''
}

// What was typed, only for a field usageFields.js marks as public, and never a
// value that looks like an email address.
export function fieldValue(el, key = fieldKey(el)) {
  if (decide(key, el) !== VALUE || !isFilled(el)) return undefined

  const value = rawValue(el).trim()

  if (value === '' || privateValue(value)) return undefined

  return value.slice(0, MAX_VALUE)
}

function skipped(el) {
  return SKIPPED_FIELD_TYPES.has((el.type || '').toLowerCase())
}

// A form's inputs, plus the custom pickers (role=combobox with data-value)
// and rich-text editors inside it, which are not form elements.
function formFields(form) {
  return [
    ...Array.from(form.elements || []),
    ...Array.from(form.querySelectorAll('[role="combobox"][data-value], [contenteditable="true"]')),
  ]
}

// The names of the fields that were filled in.
export function filledFields(form) {
  const names = []

  for (const field of formFields(form)) {
    if (skipped(field)) continue

    const name = fieldKey(field)

    if (name && isFilled(field) && !names.includes(name)) names.push(name)
  }

  return names.slice(0, 50)
}

// What was typed into the form's public fields, by key.
export function formValues(form) {
  const values = {}

  for (const field of formFields(form)) {
    if (skipped(field)) continue

    const key = fieldKey(field)
    const value = key ? fieldValue(field, key) : undefined

    if (value !== undefined && !(key in values)) values[key] = value
    if (Object.keys(values).length >= 50) break
  }

  return values
}

// Inside a form, a change carries a value only for a choice: a select, a
// ticked box or a picker. Typed text travels only with the submit, so text
// typed and deleted before saving is never sent. Outside a form (filters and
// searches) any public value goes with the change.
function changeCarriesValue(el) {
  if (!(el.form || el.closest('form'))) return true

  const type = (el.type || '').toLowerCase()

  return el.tagName.toLowerCase() === 'select' || type === 'checkbox' || type === 'radio' || isCombobox(el)
}

// One field changed (a change event): its key, whether it is filled, and
// what it holds if usageFields.js and changeCarriesValue() allow. Null for
// fields with no key.
export function describeChange(node) {
  const el = node instanceof Element ? node : null

  if (!el || skipped(el)) return null

  const field = fieldKey(el)

  if (!field) return null

  const value = changeCarriesValue(el) ? fieldValue(el, field) : undefined

  return { field, filled: isFilled(el), value: value ?? null }
}
