// Which form fields have what was typed into them recorded by usage logging
// (utils/usageLog.js). Every other field records only whether it was filled
// in. This file is the one place to read every decision.
//
// The rule: we record what is typed into fields that other members or the
// public can see anyway (group, event and repair details, a person's profile)
// and non-personal choices (filters, settings, admin reference data). Never
// passwords, email addresses or other private details.
//
// decide() applies hard rules first, whatever this list says: password,
// email, phone, hidden and file inputs, read-only and disabled fields, keys
// containing any of PRIVATE_KEY_PARTS, and any value that looks like an email
// address are never recorded. The server (UsageController) drops values for
// the same keys, and a PHPUnit test checks the two lists match.
//
// Keys are what usageLog.js records for a field: its data-testid, else an id
// that bootstrap-vue-next did not generate, else its name. A rich-text editor
// is keyed by the data-testid on its own root (data-usage-editor), so one
// without a key is never recorded. A key ending in * covers every key
// with that prefix. A field not listed here is never recorded with its value,
// so a new field stays private until someone decides. tests/utils/usageFields.spec.js
// fails when a field in client/app is missing from this list, or when an
// entry no longer matches any field.

export const VALUE = 'value'
export const OMIT = 'omit'

export const FIELDS = {
  // Groups: on the group page, which any member can see.
  'group-form-name': VALUE,
  'group-form-website': VALUE,
  'group-form-description': VALUE,
  'group-form-area': VALUE,
  'group-form-timezone': VALUE,
  'group-form-networks-search': VALUE,
  'group-form-tags-search': VALUE,
  'group-form-moderate': VALUE,
  // Shown on the group page, but email addresses are never recorded.
  'group-form-email': OMIT,
  // Shown on the group page, but often a person's own mobile, and long digit
  // runs are blanked anyway.
  'group-form-phone': OMIT,
  // Network-defined extra fields; what networks put in them is unknown.
  'group-network-data-field-*': OMIT,
  'group-network-data-new-label': OMIT,

  // Addresses of groups and events (LocationPicker): on their pages and maps.
  'location-picker-input': VALUE,
  'location-picker-postcode': VALUE,
  'location-picker-lat': VALUE,
  'location-picker-lng': VALUE,

  // Events: on the event page.
  'event-form-venue': VALUE,
  'event-form-online': VALUE,
  'event-form-link': VALUE,
  'event-form-description': VALUE,
  'event-form-date-native': VALUE,
  'event-form-start': VALUE,
  'event-form-end': VALUE,
  'event-approve': VALUE,
  'event-attendees-participants-count-input': VALUE,
  'event-attendees-volunteers-count-input': VALUE,
  // Adding a volunteer names a person; not public.
  'event-add-volunteer-user': OMIT,
  'event-add-volunteer-name': OMIT,
  'event-add-volunteer-email': OMIT,

  // Invites: address lists and personal messages; the links are read-only.
  'event-invite-all-members': OMIT,
  'event-invite-message': OMIT,
  'event-invite-link': OMIT,
  'group-invite-emails': OMIT,
  'group-invite-message': OMIT,
  'group-invite-link': OMIT,
  // The same key for every tag picker, including the invite address entry.
  'tag-multiselect-input': OMIT,

  // Repair records: in the event's device list and the repair data export.
  'device-form-item-type': VALUE,
  'device-form-category': VALUE,
  'device-form-brand': VALUE,
  'device-form-model': VALUE,
  'device-form-age': VALUE,
  'device-form-weight': VALUE,
  'device-form-problem': VALUE,
  'device-form-status': VALUE,
  'device-form-next-steps': VALUE,
  'device-form-spare-parts': VALUE,
  'device-form-barrier': VALUE,
  'device-form-quantity': VALUE,
  // Only in the edit form, for the people who can edit the record.
  'device-form-notes': OMIT,
  // A group's own cross-reference id; not shown anywhere.
  'device-form-reference': OMIT,

  // Profile: the profile page, which any member can see.
  'profile-name': VALUE,
  'profile-country': VALUE,
  'profile-town-city': VALUE,
  'profile-biography': VALUE,
  'language-select': VALUE,
  'skills-select': VALUE,
  'repair-dir-select': VALUE,
  'profile-email': OMIT,
  'profile-age': OMIT,
  'profile-gender': OMIT,
  // A yes/no, but its key names email, so the hard rule omits it.
  'email-preferences-invites': OMIT,

  // Registration and the consent page: the same profile details and choices.
  'register-name': VALUE,
  'register-city': VALUE,
  'register-country': VALUE,
  'register-skill-*': VALUE,
  'register-newsletter': VALUE,
  // A yes/no to invites to nearby events, but the key contains 'invite', so
  // the hard rule omits it.
  'register-invites': OMIT,
  'register-consent-gdpr': VALUE,
  'register-consent-future-data': VALUE,
  'register-email': OMIT,
  'register-age': OMIT,
  'register-gender': OMIT,
  'register-password': OMIT,
  'register-password-confirmation': OMIT,
  // Bots fill the hidden honeypot field; people never see it.
  'register-honeypot': OMIT,
  'consent-name': VALUE,
  'consent-city': VALUE,
  'consent-country': VALUE,
  'consent-skill-*': VALUE,
  'consent-newsletter': VALUE,
  // As register-invites.
  'consent-invites': OMIT,
  'consent-gdpr': VALUE,
  'consent-future-data': VALUE,
  'consent-email': OMIT,
  'consent-age': OMIT,
  'consent-gender': OMIT,

  // Signing in and passwords.
  'login-email': OMIT,
  'login-password': OMIT,
  'login-honeypot': OMIT,
  'recover-email': OMIT,
  'reset-email': OMIT,
  'reset-password': OMIT,
  'reset-password-confirmation': OMIT,
  'password-current': OMIT,
  'password-new': OMIT,
  'password-new-repeat': OMIT,

  // Searches and filters over public data.
  'event-filters-search': VALUE,
  'event-filters-start': VALUE,
  'event-filters-end': VALUE,
  'groups-table-filter-name': VALUE,
  'groups-table-filter-tags-search': VALUE,
  'device-search-powered': VALUE,
  'device-search-category': VALUE,
  'device-search-item-type': VALUE,
  'device-search-brand': VALUE,
  'device-search-model': VALUE,
  'device-search-comments': VALUE,
  'device-search-status': VALUE,
  'device-search-group': VALUE,
  'device-search-from-date': VALUE,
  'device-search-to-date': VALUE,
  'add-data-group': VALUE,
  'add-data-event': VALUE,
  'calendars-area-select': VALUE,

  // Admin: the user list. Choices are recorded; searches for a person are not.
  'users-filter-country': VALUE,
  'users-filter-role': VALUE,
  'users-filter-permissions': VALUE,
  'users-filter-name': OMIT,
  'users-filter-email': OMIT,
  'users-filter-location': OMIT,
  'create-user-role': VALUE,
  // A new person's name, typed by an admin before they have a profile.
  'create-user-name': OMIT,
  'create-user-email': OMIT,
  'create-user-password': OMIT,
  'create-user-password-repeat': OMIT,

  // Admin: a user's role, groups and permissions.
  'admin-role-select': VALUE,
  'admin-groups-select': VALUE,
  'admin-preference-*': VALUE,
  'admin-permission-*': VALUE,

  // Admin: roles, tags, brands, skills, categories and networks.
  'roles-edit-name': VALUE,
  'role-permission-*': VALUE,
  'network-tags-create-name': VALUE,
  'network-tags-create-description': VALUE,
  'network-tags-edit-name': VALUE,
  'network-tags-edit-description': VALUE,
  'network-associate-groups-select': VALUE,
  // Could carry the address of a private reporting dashboard.
  'network-edit-reporting-url': OMIT,
  'brands-create-*': VALUE,
  'brands-edit-*': VALUE,
  'tags-create-*': VALUE,
  'tags-edit-*': VALUE,
  'skills-create-*': VALUE,
  'skills-edit-*': VALUE,
  'category-create-*': VALUE,
  'category-edit-*': VALUE,

  // The cookie settings dialog.
  'cookie-analytics-yes': VALUE,
  'cookie-analytics-no': VALUE,
  'cookie-toggle-*': VALUE,

  // Read-only links and embed codes: nothing is typed, and calendar links hold private keys.
  'event-share-stats-headline-embed': OMIT,
  'event-share-stats-co2-embed': OMIT,
  'group-share-stats-headline-embed': OMIT,
  'group-share-stats-co2-embed': OMIT,
  'calendars-user-url': OMIT,
  'calendars-area-url': OMIT,
  'party-calendar-url': OMIT,
  'group-events-calendar-url': OMIT,

  // Photos.
  'tus-image-upload-file-input': OMIT,
}

// Fields with no stable key at all, so they can never be recorded with a
// value. Listed by file so the completeness test can tell them from new,
// unclassified fields.
export const UNKEYED = {
  // Read-only calendar links for each group, and the admin all-events link.
  'components/profile/CalendarsTab.vue': 2,
  // The profile photo file input.
  'components/profile/ProfilePhotoTab.vue': 1,
}

// Parts of a key that mark it as private whatever FIELDS says, matched
// anywhere in the key: 'mail' catches email, e-mail and useremail, 'tel' and
// 'phone' catch telephone and phonenumber. Chosen so that no VALUE key above
// contains one (tests/utils/usageFields.spec.js checks), and so that the
// group and event location fields are not caught. Keep in step with
// UsageController::PRIVATE_KEY_PARTS; a PHPUnit test checks they match.
export const PRIVATE_KEY_PARTS = ['pass', 'pwd', 'mail', 'phone', 'tel', 'mobile', 'contact', 'gender', 'sex', 'birth', 'dob', 'invite', 'honeypot', 'token', 'secret']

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
