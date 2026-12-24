import { isAcceptableAccent, isAcceptableHighlight, normaliseHex } from './themeColours.js'

// Which look and which colours apply right now, from the three things that
// can say: the person's own choice on this device, the site they are on, and
// the group whose page is open. Pure, so the rule is pinned by table tests.

const LOOKS = ['classic', 'modern']

function validLook(value) {
  return LOOKS.includes(value) ? value : null
}

// The colours of one theme that are acceptable; the rest are dropped so one
// bad value never takes the good one down with it.
function validColours(theme) {
  const colours = {}

  if (isAcceptableAccent(theme?.accent)) {
    colours.accent = normaliseHex(theme.accent)
  }

  if (isAcceptableHighlight(theme?.highlight)) {
    colours.highlight = normaliseHex(theme.highlight)
  }

  return colours
}

/**
 * @param {{choice?: string|null, site?: object|null, group?: object|null}} input
 *   site: the session's site ({theme, logo, ...}); group: the open group's theme
 *   ({accent, highlight}).
 * @returns {{look: 'classic'|'modern', colours: object|null, logo: string|null, source: 'group'|'site'|null}}
 */
export function effectiveTheme({ choice = null, site = null, group = null } = {}) {
  const look = validLook(choice) ?? validLook(site?.theme?.preset) ?? 'classic'

  const fromSite = validColours(site?.theme)
  // A network can turn its groups' own colours off.
  const fromGroup = site?.theme?.groups === false ? {} : validColours(group)

  const colours = { ...fromSite, ...fromGroup }
  const has = Object.keys(colours).length > 0

  let source = null

  if (Object.keys(fromGroup).length > 0) {
    source = 'group'
  } else if (Object.keys(fromSite).length > 0) {
    source = 'site'
  }

  return {
    look,
    colours: has ? colours : null,
    logo: typeof site?.logo === 'string' && site.logo !== '' ? site.logo : null,
    source,
  }
}
