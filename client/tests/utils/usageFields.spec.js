import { readFileSync, globSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FIELDS, OMIT, UNKEYED, VALUE, decide, listed, privateKey, privateValue } from '../../app/utils/usageFields.js'
import registry from '../../app/utils/usageFields.json'
import { describeChange, fieldKey, fieldValue, formValues } from '../../app/utils/usageLog.js'

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../app')

describe('utils/usageFields - decisions', () => {
  it('records what is typed into public fields', () => {
    for (const key of ['group-form-name', 'group-form-description', 'event-form-venue', 'device-form-problem',
      'device-form-category', 'profile-biography', 'device-search-brand', 'register-skill-12', 'brands-edit-brand_name']) {
      expect(decide(key), key).toBe(VALUE)
    }
  })

  it('never records a value for an unlisted field', () => {
    expect(decide('some-new-field')).toBe(OMIT)
    expect(decide(null)).toBe(OMIT)
  })

  it('never records passwords, email addresses, private details or invites', () => {
    for (const key of ['login-password', 'register-password-confirmation', 'register-email', 'profile-email',
      'group-form-email', 'group-form-phone', 'register-age', 'profile-gender', 'event-invite-message',
      'group-invite-emails', 'event-invite-all-members', 'register-honeypot', 'device-form-notes',
      'register-invites', 'consent-invites']) {
      expect(decide(key), key).toBe(OMIT)
    }
  })

  it('lets the hard rules win over the list', () => {
    // Keys that name something private, whatever the list says, matched
    // anywhere in the key.
    for (const key of ['new-email-field', 'contact-phone', 'invite-anything', 'user-password-hint', 'birthdate',
      'telephone', 'phonenumber', 'useremail', 'e-mail', 'dob', 'contact', 'user_pwd']) {
      expect(privateKey(key), key).toBe(true)
    }
    // Group and event locations are public.
    for (const key of ['location-picker-input', 'location-picker-postcode', 'group-form-area']) {
      expect(privateKey(key), key).toBe(false)
    }
    // A device's age is not a person's age.
    expect(privateKey('device-form-age')).toBe(false)

    // Input types and read-only fields, even under a public key.
    for (const type of ['password', 'email', 'tel', 'hidden', 'file']) {
      expect(decide('group-form-name', { type }), type).toBe(OMIT)
    }
    expect(decide('group-form-name', { type: 'text', readOnly: true })).toBe(OMIT)
    expect(decide('group-form-name', { type: 'text', disabled: true })).toBe(OMIT)
  })

  it('catches no field it marks public with the private-key rule', () => {
    const caught = Object.entries(FIELDS)
      .filter(([key, decision]) => decision === VALUE && privateKey(key.replace('*', 'x')))
      .map(([key]) => key)

    expect(caught).toEqual([])
  })

  it('never sends a value that looks like an email address, however written', () => {
    document.body.innerHTML = '<input data-testid="group-form-name" value="jane@example.org">'

    expect(fieldValue(document.querySelector('input'))).toBeUndefined()

    for (const value of ['jane @ example.org', 'jane(at)example.org', 'jane [at] example.org', 'jane{AT}example.org',
      'jane＠example.org', 'jane﹫example.org']) {
      expect(privateValue(value), value).toBe(true)
    }
    expect(privateValue('Restart Cafe Penge')).toBe(false)
  })

  it('lists each key once, in a group with a reason', () => {
    const keys = registry.fields.flatMap((group) => group.fields)

    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([])
    expect(registry.fields.filter((group) => !group.why || typeof group.record !== 'boolean' || !group.fields.length)).toEqual([])
    expect(registry.unkeyed.filter((entry) => !entry.why)).toEqual([])
    expect(Object.keys(FIELDS)).toHaveLength(keys.length)
  })

  it('takes the longest matching prefix', () => {
    expect(listed('register-skill-3')).toBe(VALUE)
    expect(listed('group-network-data-field-crm')).toBe(OMIT)
  })
})

describe('utils/usageLog - values from the page', () => {
  it('sends values for public fields only, including pickers and editors', () => {
    document.body.innerHTML = `
      <form>
        <input data-testid="group-form-name" value="Restart Cafe">
        <input data-testid="group-form-email" type="email" value="hello@example.org">
        <input data-testid="group-form-phone" value="07700 900123">
        <input data-testid="register-password" type="password" value="hunter2">
        <textarea data-testid="group-invite-message">Come along</textarea>
        <input data-testid="unclassified-field" value="anything">
        <input data-testid="calendars-user-url" readonly value="https://example.org/cal/secret">
        <div role="combobox" data-testid="device-form-status" data-value="1"></div>
        <div data-testid="group-form-description" data-usage-editor><div contenteditable="true">We fix things</div></div>
        <div data-testid="group-form-name"><div contenteditable="true">An editor with no key of its own</div></div>
        <input data-testid="event-form-online" type="checkbox" checked>
        <input data-testid="group-form-website" value="">
      </form>`

    expect(formValues(document.querySelector('form'))).toEqual({
      'group-form-name': 'Restart Cafe',
      'device-form-status': '1',
      'group-form-description': 'We fix things',
      'event-form-online': 'true',
    })
  })

  it('cuts values to 500 characters', () => {
    document.body.innerHTML = `<textarea data-testid="device-form-problem">${'x'.repeat(600)}</textarea>`

    expect(fieldValue(document.querySelector('textarea'))).toHaveLength(500)
  })

  it('never keys an editor by an ancestor outside its own root', () => {
    document.body.innerHTML = `
      <div data-testid="group-form-name"><div contenteditable="true">Draft</div></div>
      <div data-testid="event-form-description" data-usage-editor><div><div contenteditable="true">Ours</div></div></div>`
    const [stray, editor] = document.querySelectorAll('[contenteditable]')

    expect(fieldKey(stray)).toBeNull()
    expect(fieldValue(stray)).toBeUndefined()
    expect(fieldKey(editor)).toBe('event-form-description')
    expect(fieldValue(editor)).toBe('Ours')
  })

  it('inside a form, sends values on change only for choices, never for typed text', () => {
    document.body.innerHTML = `
      <form>
        <input data-testid="group-form-name" value="Half-typed draft">
        <textarea data-testid="device-form-problem">Typed then deleted</textarea>
        <select data-testid="device-form-quantity"><option value="1">1</option><option value="3" selected>3</option></select>
        <input data-testid="event-form-online" type="checkbox" checked>
        <input data-testid="cookie-analytics-yes" type="radio" value="true" checked>
      </form>`
    const [text, textarea, select, checkbox, radio] = document.querySelectorAll('input, textarea, select')

    expect(describeChange(text)).toEqual({ field: 'group-form-name', filled: true, value: null })
    expect(describeChange(textarea)).toEqual({ field: 'device-form-problem', filled: true, value: null })
    expect(describeChange(select)).toEqual({ field: 'device-form-quantity', filled: true, value: '3' })
    expect(describeChange(checkbox)).toEqual({ field: 'event-form-online', filled: true, value: 'true' })
    expect(describeChange(radio)).toEqual({ field: 'cookie-analytics-yes', filled: true, value: 'true' })

    // The typed text goes with the submit instead.
    expect(formValues(document.querySelector('form'))).toMatchObject({
      'group-form-name': 'Half-typed draft',
      'device-form-problem': 'Typed then deleted',
    })
  })

  it('outside a form, sends a public value on change, as for filters and searches', () => {
    document.body.innerHTML = '<input data-testid="device-search-brand" value="Dyson"><textarea data-testid="device-search-comments">hum</textarea>'
    const [input, textarea] = document.querySelectorAll('input, textarea')

    expect(describeChange(input)).toEqual({ field: 'device-search-brand', filled: true, value: 'Dyson' })
    expect(describeChange(textarea)).toEqual({ field: 'device-search-comments', filled: true, value: 'hum' })
  })

  it('describes a changed field, with a value only when it is public', () => {
    document.body.innerHTML = `
      <select data-testid="device-search-status"><option value="">-</option><option value="2" selected>Repairable</option></select>
      <input data-testid="users-filter-name" value="Jane Bloggs">
      <input data-testid="login-password" type="password" value="hunter2">
      <input value="no key">`
    const [select, name, password, unkeyed] = document.querySelectorAll('select, input')

    expect(describeChange(select)).toEqual({ field: 'device-search-status', filled: true, value: '2' })
    expect(describeChange(name)).toEqual({ field: 'users-filter-name', filled: true, value: null })
    expect(describeChange(password)).toBeNull()
    expect(describeChange(unkeyed)).toBeNull()
  })
})

// Every form field in client/app must be classified in FIELDS, and every
// entry in FIELDS must still match a field.
const NATIVE = /<(input|textarea|select|BFormInput|BFormTextarea|BFormSelect|BFormCheckbox|BFormRadio|BFormSpinbutton|BFormCheckboxGroup|BFormRadioGroup|BFormFile)(?=[\s/>])/g
const NOT_FIELDS = new Set(['submit', 'button', 'reset', 'image'])

// Components whose own fields take their key from a prop, resolved from where
// they are used (below).
const WRAPPERS = new Set(['components/admin/AdminCrudFormField.vue', 'components/groups/GroupMultiSelect.vue',
  'components/events/EventAttendanceCount.vue'])

function template(src) {
  const start = src.indexOf('<template')
  const end = src.lastIndexOf('</template>')
  return start >= 0 && end > start ? src.slice(start, end) : ''
}

// The attributes of the tag starting at `from`, up to its closing > outside quotes.
function tagAttributes(text, from) {
  let quote = null
  let i = from
  for (; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c
    } else if (c === '>') {
      break
    }
  }
  const attrs = {}
  for (const m of text.slice(from, i).matchAll(/([:@#]?[A-Za-z][\w.:-]*)(?:\s*=\s*"([^"]*)")?/g)) {
    attrs[m[1]] = m[2] ?? ''
  }
  return attrs
}

function tagsIn(text, pattern) {
  return [...text.matchAll(pattern)].map((m) => ({ tag: m[1], attrs: tagAttributes(text, m.index + m[0].length) }))
}

// A key, or a prefix (for `prefix-${...}`), or null for an unkeyed field.
function keyOf(attrs) {
  for (const name of ['data-testid', 'id', 'name']) {
    if (attrs[name]) return { key: attrs[name] }
    const bound = attrs[`:${name}`]
    if (bound !== undefined) {
      const literal = bound.match(/^`([^`$]*)\$\{/)
      return literal ? { prefix: literal[1] } : { dynamic: bound }
    }
  }
  return null
}

function coveredByPattern(prefix) {
  return Object.keys(FIELDS).find((p) => p.endsWith('*') && prefix.startsWith(p.slice(0, -1)) && prefix.length > 0)
}

function scan() {
  const keys = new Set()
  const prefixes = new Set()
  const problems = []
  const unkeyed = {}

  for (const rel of globSync('**/*.vue', { cwd: APP })) {
    const text = template(readFileSync(join(APP, rel), 'utf8'))

    for (const { tag, attrs } of tagsIn(text, NATIVE)) {
      if (tag === 'input' && NOT_FIELDS.has(attrs.type)) continue

      const k = keyOf(attrs)

      if (!k) {
        unkeyed[rel] = (unkeyed[rel] || 0) + 1
      } else if (k.key) {
        keys.add(k.key)
      } else if (k.prefix) {
        prefixes.add(k.prefix)
      } else if (!WRAPPERS.has(rel)) {
        problems.push(`${rel}: <${tag}> has a key no test can resolve (${k.dynamic})`)
      }
    }

    // Wrappers, by where they are used.
    for (const { attrs } of tagsIn(text, /<(GroupMultiSelect)(?=[\s/>])/g)) keys.add(`${attrs.testid || 'group-multiselect'}-search`)
    for (const { attrs } of tagsIn(text, /<(EventAttendanceCount)(?=[\s/>])/g)) keys.add(`${attrs.testid}-input`)
    for (const { attrs } of tagsIn(text, /<(RichTextEditor)(?=[\s/>])/g)) keys.add(attrs.testid)
    for (const { attrs } of tagsIn(text, /<(AdminCrudTable)(?=[\s/>])/g)) {
      prefixes.add(`${attrs['testid-prefix']}-create-`)
      prefixes.add(`${attrs['testid-prefix']}-edit-`)
    }
    // DeviceForm's custom pickers.
    for (const { attrs } of tagsIn(text, /<(div)(?=[\s/>])/g)) {
      if (attrs.role === 'combobox' && attrs[':data-value'] !== undefined) keys.add(attrs['data-testid'])
    }
  }

  return { keys, prefixes, problems, unkeyed }
}

describe('utils/usageFields - every field is classified', () => {
  const { keys, prefixes, problems, unkeyed } = scan()

  it('finds the fields it is meant to check', () => {
    // A sanity check that the scan reads the templates at all.
    expect(keys.has('group-form-name')).toBe(true)
    expect(keys.has('device-form-status')).toBe(true)
    expect(keys.has('group-form-description')).toBe(true)
    expect(prefixes.has('brands-create-')).toBe(true)
    expect(keys.size).toBeGreaterThan(100)
  })

  it('has no field whose key cannot be worked out', () => {
    expect(problems).toEqual([])
  })

  it('classifies every field in client/app', () => {
    const missing = [
      ...[...keys].filter((key) => listed(key) === undefined),
      ...[...prefixes].filter((prefix) => !coveredByPattern(prefix)).map((prefix) => `${prefix}*`),
    ]

    expect(missing, 'Add these to client/app/utils/usageFields.json').toEqual([])
  })

  it('lists exactly the fields that have no key', () => {
    expect(unkeyed).toEqual(UNKEYED)
  })

  it('has no entries that no longer match a field', () => {
    const stale = Object.keys(FIELDS).filter((entry) => entry.endsWith('*')
      ? ![...prefixes, ...keys].some((k) => k.startsWith(entry.slice(0, -1)))
      : !keys.has(entry))

    expect(stale, 'Remove these from client/app/utils/usageFields.json').toEqual([])
  })
})
