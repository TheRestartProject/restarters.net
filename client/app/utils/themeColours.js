// Colour rules for a site's or a group's own colours.
//
// Pure functions, no DOM. The same acceptance rules run on the server, which
// shares tests/fixtures/theme-colours.json with this file's tests, so a colour
// is accepted or refused the same way in both places.
//
// deriveTheme() turns the one or two colours somebody chose into every
// --rs-* custom property the stylesheet derives from the teal (accent) and the
// amber (highlight). It writes plain hex and comma-separated rgb triples,
// because the stylesheet must work without colour-mix() or relative colours.
// Bootstrap's own --bs-* properties need no entries of their own: the mapping
// block in _bootstrap.scss points them at these tokens.

const HEX = /^#[0-9a-fA-F]{6}$/
const SHORT_HEX = /^#[0-9a-fA-F]{3}$/

// Accent is a fill, a tab marker and a focus ring, so it must be visible on a
// white page; text in the accent is derived separately and made readable.
const MIN_ACCENT_CONTRAST = 3
// Highlight only has to be told apart from white.
const MIN_HIGHLIGHT_CONTRAST = 1.25
// WCAG AA for body text.
const MIN_TEXT_CONTRAST = 4.5

// One darkening step for links: each channel keeps this share of its value.
const DARKEN_STEP = 0.94
const MAX_DARKEN_STEPS = 80

const WHITE = '#ffffff'

// The page, card and text colours of each look, which the derived colours must
// read well against. Kept in step with the tokens of the same names.
export const SURFACES = {
  classic: { page: '#f5f7fa', paper: '#ffffff', ink: '#222222' },
  modern: { page: '#f4f6f5', paper: '#ffffff', ink: '#122b31' },
}

/**
 * @param {string} hex #rrggbb (either case) or #rgb
 * @returns {[number, number, number] | null}
 */
export function parseHex(hex) {
  if (typeof hex !== 'string') {
    return null
  }

  if (SHORT_HEX.test(hex)) {
    return [1, 2, 3].map((i) => parseInt(hex[i] + hex[i], 16))
  }

  if (!HEX.test(hex)) {
    return null
  }

  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

function toHex(rgb) {
  return '#' + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')
}

function triple(rgb) {
  return rgb.join(', ')
}

function luminance([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
}

/**
 * WCAG contrast ratio of two colours (1 to 21); 0 when either is not a colour.
 */
export function contrast(a, b) {
  const ca = typeof a === 'string' ? parseHex(a) : a
  const cb = typeof b === 'string' ? parseHex(b) : b

  if (!ca || !cb) {
    return 0
  }

  const [hi, lo] = [luminance(ca), luminance(cb)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

export function isAcceptableAccent(hex) {
  return typeof hex === 'string' && HEX.test(hex) && contrast(hex, WHITE) >= MIN_ACCENT_CONTRAST
}

export function isAcceptableHighlight(hex) {
  return typeof hex === 'string' && HEX.test(hex) && contrast(hex, WHITE) >= MIN_HIGHLIGHT_CONTRAST
}

// Lower-case #rrggbb, or null when it is not a colour.
export function normaliseHex(hex) {
  const rgb = parseHex(hex)
  return rgb ? toHex(rgb) : null
}

// Share t of b mixed into a: a tint of a toward b.
function mix(a, b, t) {
  return a.map((c, i) => c * (1 - t) + b[i] * t)
}

function scale(rgb, factor) {
  return rgb.map((c) => Math.floor(c * factor))
}

// Whichever of white and the ink reads better on this fill.
function textOn(fill, ink) {
  return contrast(WHITE, fill) > contrast(ink, fill) ? WHITE : toHex(parseHex(ink))
}

// The accent darkened step by step until it reads as text on every given
// background; hover is one further step. A colour that already reads keeps its
// own value, and one that cannot get darker (black) hovers as itself.
function readableLink(accent, backgrounds) {
  let colour = accent

  for (let i = 0; i < MAX_DARKEN_STEPS; i++) {
    if (backgrounds.every((bg) => contrast(colour, bg) >= MIN_TEXT_CONTRAST)) {
      break
    }

    colour = scale(colour, DARKEN_STEP)
  }

  return { link: colour, hover: scale(colour, DARKEN_STEP) }
}

/**
 * @param {{accent?: string, highlight?: string}} colours  only the ones set
 * @param {{page: string, paper: string, ink: string}} surfaces  the look they sit on
 * @returns {Record<string, string>} custom property name -> value; keys only
 *   for the colours given
 */
export function deriveTheme({ accent, highlight } = {}, { page, paper, ink } = SURFACES.classic) {
  const out = {}
  const pageRgb = parseHex(page)
  const paperRgb = parseHex(paper)
  const inkRgb = parseHex(ink)
  const accentRgb = parseHex(accent)
  const highlightRgb = parseHex(highlight)
  // Colours are saved for the site's own look but shown in whichever look is
  // active, so a link has to read on every look's page, not only this one's.
  const otherPages = Object.values(SURFACES).map((surface) => parseHex(surface.page))

  if (accentRgb) {
    const { link, hover } = readableLink(accentRgb, [pageRgb, paperRgb, ...otherPages])
    const soft = mix(accentRgb, paperRgb, 0.25)

    out['--rs-accent'] = toHex(accentRgb)
    out['--rs-accent-rgb'] = triple(accentRgb)
    out['--rs-accent-on'] = textOn(accentRgb, ink)
    // Teal text that is not a link has to be as readable as a link is.
    out['--rs-accent-text'] = toHex(link)
    out['--rs-accent-soft'] = toHex(soft)
    // The soft teal is lighter than the accent, so what reads on one may not on the other.
    out['--rs-accent-soft-on'] = textOn(soft, ink)
    out['--rs-accent-soft-text'] = toHex(link)
    out['--rs-accent-wash'] = toHex(mix(accentRgb, paperRgb, 0.8))
    out['--rs-accent-edge'] = toHex(mix(accentRgb, paperRgb, 0.5))
    out['--rs-accent-deep'] = toHex(mix(accentRgb, inkRgb, 0.5))
    out['--rs-accent-bright'] = toHex(accentRgb.map((c) => c * 1.19))
    // Custom colours always get a readable link, even when the accent itself
    // is the classic teal (3.4:1 on the classic page). The untouched classic
    // look never goes through here.
    out['--rs-link'] = toHex(link)
    out['--rs-link-rgb'] = triple(link)
    out['--rs-link-hover'] = toHex(hover)
    out['--rs-link-hover-rgb'] = triple(hover)
    // Whole shadow values in the accent. A look with its own idea of elevation
    // leaves these out (see themeProperties).
    out['--rs-shadow-box-accent'] = `5px 5px 0 0 ${toHex(accentRgb)}`
    out['--rs-shadow-box-accent-soft'] = `5px 5px 0 0 ${toHex(soft)}`
    out['--rs-shadow-focus'] = `0 0 0 0.25rem rgba(${triple(accentRgb)}, 0.25)`
  }

  if (highlightRgb) {
    out['--rs-highlight'] = toHex(highlightRgb)
    out['--rs-highlight-rgb'] = triple(highlightRgb)
    out['--rs-highlight-on'] = textOn(highlightRgb, ink)
    out['--rs-highlight-wash'] = toHex(mix(highlightRgb, paperRgb, 0.8))
    out['--rs-highlight-tint'] = toHex(mix(highlightRgb, paperRgb, 0.83))
  }

  return out
}

// What goes on <html> for these colours in this look. Modern draws elevation
// and focus its own way, so the hard accent shadows and the focus ring are
// left to it.
export function themeProperties(colours, look = 'classic') {
  if (!colours) {
    return {}
  }

  const derived = deriveTheme(colours, SURFACES[look] ?? SURFACES.classic)

  if (look !== 'modern') {
    return derived
  }

  return Object.fromEntries(Object.entries(derived).filter(([name]) => !name.startsWith('--rs-shadow-')))
}
