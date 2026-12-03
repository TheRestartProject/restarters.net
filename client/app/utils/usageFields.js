// Which form fields have what was typed into them recorded by usage logging
// (utils/usageLog.js). Every other field records only whether it was filled
// in. The decisions, each group with its reason, are in usageFields.json:
// the one place to read every decision.
//
// The rule: we record what is typed into fields that other members or the
// public can see anyway (group, event and repair details, a person's profile)
// and non-personal choices (filters, settings, admin reference data). Never
// passwords, email addresses or other private details.
//
// decide() applies hard rules first, whatever the list says: password,
// email, phone, hidden and file inputs, read-only and disabled fields, keys
// containing any of PRIVATE_KEY_PARTS, and any value that looks like an email
// address are never recorded. The server (UsageController) drops values for
// the same keys, and a PHPUnit test checks the two lists match.
//
// Keys are what usageLog.js records for a field: its data-testid, else an id
// that bootstrap-vue-next did not generate, else its name. A rich-text editor
// is keyed by the data-testid on its own root (data-usage-editor), so one
// without a key is never recorded. A key ending in * covers every key with
// that prefix. A field not listed is never recorded with its value, so a new
// field stays private until someone decides. tests/utils/usageFields.spec.js
// fails when a field in client/app is missing from the list, or when an entry
// no longer matches a field.

import registry from './usageFields.json'

export const VALUE = 'value'
export const OMIT = 'omit'

// Every listed key and its decision.
export const FIELDS = Object.fromEntries(
  registry.fields.flatMap((group) => group.fields.map((key) => [key, group.record ? VALUE : OMIT]))
)

// Files whose fields have no stable key, so can never be recorded with a
// value, with how many each has: the completeness test tells them from new,
// unclassified fields.
export const UNKEYED = Object.fromEntries(registry.unkeyed.map(({ file, count }) => [file, count]))

// Parts of a key that mark it as private whatever FIELDS says, matched
// anywhere in the key (see usageFields.json for why these).
export const PRIVATE_KEY_PARTS = registry.privateKeyParts.parts

const PRIVATE_TYPES = new Set(['password', 'email', 'tel', 'hidden', 'file'])

// An email address, including written with spaces around the @, as (at),
// [at] or {at}, or with a fullwidth or small @. Same as UsageController::EMAIL.
const EMAIL = /[^\s@＠﹫()[\]{}]+\s*(?:[@＠﹫]|[([{]\s*at\s*[)\]}])\s*[^\s@＠﹫]+/iu

export function listed(key) {
  if (!key) return undefined
  if (Object.hasOwn(FIELDS, key)) return FIELDS[key]

  let best
  for (const [pattern, decision] of Object.entries(FIELDS)) {
    if (pattern.endsWith('*') && key.startsWith(pattern.slice(0, -1))) {
      // The longest matching prefix wins.
      if (!best || pattern.length > best[0].length) best = [pattern, decision]
    }
  }

  return best?.[1]
}

export function privateKey(key) {
  const lower = key.toLowerCase()

  return PRIVATE_KEY_PARTS.some((part) => lower.includes(part))
}

// VALUE if what was typed into this field may be recorded, else OMIT.
export function decide(key, el) {
  if (!key || privateKey(key)) return OMIT

  if (el) {
    const type = (el.type || el.getAttribute?.('type') || '').toLowerCase()

    if (PRIVATE_TYPES.has(type) || el.readOnly || el.disabled) return OMIT
  }

  return listed(key) === VALUE ? VALUE : OMIT
}

// Whether a value itself must not be recorded, whatever the field.
export function privateValue(value) {
  return typeof value === 'string' && EMAIL.test(value)
}
