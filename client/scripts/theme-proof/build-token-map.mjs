#!/usr/bin/env node
// Writes token-map.json (the source converters read) and TOKEN-MAP.md (the same
// thing for people) from the rules below and the current stylesheets.
//
//   node scripts/theme-proof/build-token-map.mjs
//
// Every colour literal and colour Sass variable in the partials and component
// <style> blocks is matched against the rules in order; the first match decides
// its token. What no rule matches is listed under "leave as literal". Because
// the map is generated from the tree, its examples and file lists never drift:
// rerun it after a conversion.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { CLIENT, byText, walkFiles } from './lib.mjs'
import { declarations, fileLiterals, valueKey } from './literals.mjs'

// It reads the stylesheets' literals, which are tokens now: run on the converted
// tree it would overwrite the map with almost nothing.
if (!process.argv.includes('--force')) {
  console.error('The tree is converted to tokens; this would overwrite token-map.json and TOKEN-MAP.md with a map of almost nothing. Pass --force only on a tree with literals.')
  process.exit(2)
}

const APP = join(CLIENT, 'app')
const OUT = join(CLIENT, 'scripts/theme-proof')

// ----------------------------------------------------------------------- rules
// R(value(s), token, role, how-to-recognise, test) -- test sees { prop, value, sel, file }.
const P = (re) => (s) => re.test(s.prop)
const S = (re) => (s) => re.test(s.sel)
const V = (re) => (s) => re.test(s.value)
const F = (re) => (s) => re.test(s.file)
const all = (...t) => (s) => t.every((f) => f(s))
const any = (...t) => (s) => t.some((f) => f(s))
const BORDER = P(/^(border|outline)/)
const FILL = P(/^(background|background-color)$/)
const GLYPH = P(/^(fill|stroke)$/)
const COLOUR = P(/^color$/)
const SHADOW = P(/^box-shadow$/)
const INTERACTIVE = S(/(^|[^\w-])a\b|link|list-group-item|dropdown-item|marked-as-read|clear-filters|sort-header__on|nav-link|linkdrop|button/)

const RULES = [
  // Definitions and Bootstrap inputs are not converted.
  { v: '*', token: null, role: 'definition', how: 'Sass variable definitions in _variables.scss. Bootstrap consumes them at compile time, so they stay literal.', test: F(/_variables\.scss$/) },

  // Composite shadows first: the whole declaration value is replaced.
  { v: '#222', token: '--rs-shadow-panel', role: 'hard shadow of a panel', how: 'box-shadow: 6px 6px 0 0 <ink>; replace the WHOLE value. Spelled $black or #222.', test: all(SHADOW, V(/^6px 6px 0 0 /)) },
  { v: '#222', token: '--rs-shadow-chip', role: 'hard shadow of a small chip', how: 'box-shadow: 2px 2px 0 0 <ink>.', test: all(SHADOW, V(/^2px 2px 0 0 /)) },
  { v: '#222', token: '--rs-shadow-btn', role: 'hard shadow of a button', how: 'box-shadow: 5px 5px (0 0) <ink> on a button, nav button or button-like control (!important stays outside the token).', test: all(SHADOW, V(/^5px 5px/), any(F(/_buttons\.scss$/), S(/btn|button/))) },
  { v: '#222', token: '--rs-shadow-box', role: 'hard shadow of a box, card or panel', how: 'box-shadow: 5px 5px <ink>, in any of its spellings (5px 5px #222, 5px 5px 0 #222, 5px 5px 0 0 #222): the check reads them as one shadow.', test: all(SHADOW, V(/^5px 5px/)) },
  { v: '#000', token: '--rs-shadow-panel-black', role: 'hard shadow of a panel, in pure black', how: 'box-shadow: 6px 6px 0 0 <black>; replace the whole value.', test: all(SHADOW, V(/^6px 6px 0 0 /)) },
  { v: '#000', token: '--rs-shadow-box-black', role: 'hard shadow of a box, in pure black', how: 'box-shadow: 5px 5px (0 0) <black>.', test: all(SHADOW, V(/^5px 5px/)) },
  { v: '#0394a6', token: '--rs-shadow-box-accent', role: 'hard shadow in the brand teal', how: 'box-shadow: 5px 5px (0 0) #0394a6.', test: SHADOW },
  { v: '#4aaebc', token: '--rs-shadow-box-accent-soft', role: 'hard shadow in the light teal', how: 'box-shadow: 5px 5px 0 0 #4aaebc.', test: SHADOW },
  { v: '#fff', token: '--rs-shadow-btn-on-dark', role: 'white hard shadow (tertiary button)', how: 'box-shadow: 5px 5px 0 0 $white.', test: SHADOW },
  { v: 'gray', token: '--rs-shadow-btn-disabled', role: 'disabled button shadow', how: 'box-shadow: 5px 5px 0 0 grey !important (the grey keyword).', test: SHADOW },
  { v: 'rgba(0, 0, 0, 0.15)', token: '--rs-shadow-overlay', role: 'soft shadow under a floating list', how: 'box-shadow: 0 4px 8px rgba(0,0,0,.15) (suggestion lists). Replace the whole value.', test: all(SHADOW, V(/^0 4px 8px /)) },
  { v: 'rgba(0, 0, 0, 0.15)', token: '--rs-shadow-menu', role: 'soft shadow under the account menu', how: 'box-shadow: 0 12px 12px rgba(0,0,0,.15).', test: all(SHADOW, V(/^0 12px 12px /)) },
  { v: 'rgba(0, 0, 0, 0.15)', token: 'rgba(var(--rs-black-rgb), 0.15)', role: 'soft shadow, other geometry', how: 'Any other rgba(0,0,0,.15) shadow: keep the geometry, write the colour as rgba(var(--rs-black-rgb), .15).', test: SHADOW },
  { v: 'rgba(0, 0, 0, 0.17)', token: '--rs-shadow-bar', role: 'shadow under the top bar', how: 'box-shadow: 2px 5px 5px rgba(0,0,0,.17).', test: all(SHADOW, V(/^2px 5px 5px /)) },
  { v: 'rgba(0, 0, 0, 0.17)', token: '--rs-shadow-bar-left', role: 'shadow beside the notification list', how: 'box-shadow: -2px 5px 5px rgba(0,0,0,.17).', test: all(SHADOW, V(/^-2px 5px 5px /)) },
  { v: 'rgba(0, 0, 0, 0.4)', token: '--rs-shadow-sheet', role: 'shadow above the language sheet', how: 'box-shadow: 0 -10px 15px rgba(0,0,0,.4).', test: SHADOW },

  // Alpha forms
  { v: 'rgba(0, 0, 0, 0.3)', token: 'rgba(var(--rs-black-rgb), 0.3)', role: 'black at 30%', how: 'Write rgba(var(--rs-black-rgb), .3). Black, not ink.', test: () => true },
  { v: 'rgba(0, 0, 0, 0.4)', token: 'rgba(var(--rs-black-rgb), 0.4)', role: 'black at 40%', how: 'Write rgba(var(--rs-black-rgb), .4).', test: () => true },
  { v: 'rgba(0, 0, 0, 0.15)', token: 'rgba(var(--rs-black-rgb), 0.15)', role: 'black at 15%', how: 'Write rgba(var(--rs-black-rgb), .15).', test: () => true },
  { v: 'rgba(0, 0, 0, 0.17)', token: 'rgba(var(--rs-black-rgb), 0.17)', role: 'black at 17%', how: 'Write rgba(var(--rs-black-rgb), .17).', test: () => true },
  { v: 'rgba(34, 34, 34, 0.125)', token: 'rgba(var(--rs-ink-rgb), 0.125)', role: 'ink at 12.5% (entry panel edge)', how: 'Write rgba(var(--rs-ink-rgb), .125).', test: () => true },
  { v: 'rgba(255, 255, 255, 0.75)', token: 'rgba(var(--rs-on-dark-rgb), 0.75)', role: 'white text on the dark cookie bar', how: 'Write rgba(var(--rs-on-dark-rgb), .75).', test: () => true },
  { v: '#222', token: 'rgba(var(--rs-ink-rgb), 0.5)', role: 'ink at 50% (button focus ring)', how: 'rgba($black, 0.5) in a focus box-shadow becomes rgba(var(--rs-ink-rgb), .5).', test: all(SHADOW, V(/rgba\(/)) },

  // Ink #222
  { v: '#222', token: '--rs-edge', role: 'outline, divider or rule', how: 'Any border*/outline colour: 1px solid, 2px solid, dashed rules, table row rules. Keep the width; only the colour becomes var(--rs-edge). A dashed rule also takes var(--rs-rule-style) for "dashed".', test: BORDER },
  { v: '#222', token: '--rs-fill-dark', role: 'solid dark fill with light text', how: 'background/background-color: ink behind on-dark text (menus, call-to-action bar, active tab marker, checked checkbox label, new-highlight badge).', test: FILL },
  { v: '#222', token: '--rs-highlight-on', role: 'text on an amber fill', how: 'color: ink in a rule whose background is amber (.btn-secondary, .panel__orange, chips, the active date-picker cell, checked .btn-checkbox).', test: all(COLOUR, S(/btn-secondary|panel__orange|multiselect__chip|cell\.active|checked/)) },
  { v: '#222', token: '--rs-accent-on', role: 'text on a teal fill', how: 'color: ink in a rule whose background is teal or light teal (.latest-repairs__card, tab/summary headers on $primary).', test: all(COLOUR, S(/latest-repairs__card|collapse-content|nav-tab-summary|accordion-tab-header/)) },
  { v: '#222', token: '--rs-ink', role: 'text, headings and icons', how: 'color, fill or stroke in ink: headings, body copy forced to ink, navigation, button labels, SVG icon fills.', test: any(COLOUR, GLYPH) },

  // Black #000
  { v: '#000', token: '--rs-black', role: 'arrow or caret glyph', how: 'border-color triangles (#000 transparent transparent) and the active sort caret: they are glyphs, not outlines.', test: all(BORDER, S(/caret|multiselect__tags::after/)) },
  { v: '#000', token: '--rs-edge-black', role: 'outline, divider or rule in pure black', how: 'Any border*/outline colour in #000 / black.', test: BORDER },
  { v: '#000', token: '--rs-black', role: 'text, fill or stroke in pure black', how: 'color, background, fill or stroke in #000 / black (links, datebox, map pin stroke, .btn-primary alert override).', test: any(COLOUR, FILL, GLYPH) },

  // White
  { v: '#fff', token: '--rs-paper', role: 'border that merges into the surface', how: 'White border on an ACTIVE tab or the active tab bottom: it hides the line between tab and pane, so it follows the surface.', test: all(BORDER, S(/active|\.bell-icon/)) },
  { v: '#fff', token: '--rs-on-dark', role: 'border or line on a dark fill', how: 'White border colour drawn on a teal or black fill (device form card dividers, the black menu spacer).', test: BORDER },
  { v: '#fff', token: '--rs-nav-bg', role: 'top bar, language bar and account menu surface', how: 'background of .navbar-start, .language-bar and .nav-wrapper .dropdown-menu.', test: all(FILL, S(/navbar-start|language-bar|nav-wrapper \.dropdown-menu/)) },
  { v: '#fff', token: '--rs-paper', role: 'surface', how: 'background/background-color white: cards, panels, inputs, rows, menus, button faces (modern restates button states by rule).', test: FILL },
  { v: '#fff', token: '--rs-on-dark', role: 'text, icon or mark on a dark/accent fill', how: 'color, fill or stroke in white: label on black/teal/muted fill, the white tick, icon on a hovered button.', test: any(COLOUR, GLYPH) },

  // Teal
  { v: '#0394a6', token: '--rs-accent-text', role: 'teal text from the Bootstrap fallback form', how: 'var(--bs-primary, #0394a6) becomes var(--bs-primary, var(--rs-accent-text)): keep Bootstrap\'s property first so the text stays identical.', test: V(/var\(--bs-primary/) },
  { v: '#0394a6', token: '--rs-link', role: 'link or other clickable text', how: 'color in teal on an anchor, list item, dropdown item, nav link, sort header or button-like control.', test: all(COLOUR, INTERACTIVE) },
  { v: '#0394a6', token: '--rs-accent-text', role: 'teal text that is not a link', how: 'color in teal on a count, figure or label.', test: COLOUR },
  { v: '#0394a6', token: '--rs-accent', role: 'fill, border, mark or icon', how: 'background, border*, fill or outline in teal: tab headers on $primary, card borders, button fills, icon paths.', test: any(FILL, BORDER, GLYPH) },
  { v: '#4aaebc', token: '--rs-accent-soft-text', role: 'light teal text', how: 'color in #4aaebc ($brand-light): counts, host labels, linkdrop captions.', test: COLOUR },
  { v: '#4aaebc', token: '--rs-accent-soft', role: 'light teal fill or border', how: 'background or border-colour in #4aaebc.', test: any(FILL, BORDER) },
  { v: '#cdeaee', token: '--rs-accent-wash', role: 'pale teal behind a selected thing', how: 'background #cdeaee (note Bootstrap\'s own tint is #cdeaed, one unit different; do not merge them).', test: FILL },
  { v: '#81cad3', token: '--rs-accent-edge', role: 'focus-edge teal', how: 'background of the onboarding dots. Bootstrap\'s compiled focus border is the same colour and stays compiled.', test: FILL },
  { v: '#155e67', token: '--rs-accent-deep', role: 'deep teal underline', how: 'border-bottom of the active page-link.', test: BORDER },
  { v: '#00b0c6', token: '--rs-accent-bright', role: 'bright teal hover', how: 'background/border of a hovered or focused pagination link.', test: any(FILL, BORDER) },
  { v: '#007bff', token: '--rs-link-blue-hover', role: 'blue link hover', how: 'darken($blue, 10%) compiles to #0062cc; use var(--rs-link-blue-hover) for the whole function call.', test: V(/darken\(/) },
  { v: '#007bff', token: '--rs-link-blue', role: 'blue navigation and footer link', how: 'color: $blue on footer headings and links and nav links.', test: COLOUR },
  { v: '#f3f3f5', token: '--rs-footer-bg', role: 'footer background', how: '#main-footer background.', test: FILL },
  { v: '#4d4d52', token: '--rs-footer-text', role: 'footer text', how: '#main-footer color (darken(#f3f3f5, 40%) as compiled).', test: COLOUR },

  // Amber
  { v: '#ffbe5f', token: '--rs-highlight-wash', role: 'pale amber for focused fields', how: 'lighten($brand-orange, 25%) compiles to #fff2df: replace the whole function call.', test: V(/lighten\(/) },
  { v: '#ffbe5f', token: '--rs-highlight', role: 'amber fill, border or mark', how: 'background, border or icon colour in #ffbe5f / $brand-orange: secondary buttons, highlighted panels, chips, active list item, calendar accents.', test: any(FILL, BORDER, COLOUR, GLYPH) },
  { v: '#fff2df', token: '--rs-highlight-wash', role: 'pale amber for focused fields', how: 'background #fff2df (the compiled lighten()).', test: FILL },
  { v: '#fff4e4', token: '--rs-highlight-tint', role: 'tinted notice panel', how: 'background of .alert-success and .information-alert.', test: FILL },

  // Greys and status
  { v: '#f5f7fa', token: '--rs-page', role: 'page background or a surface that matches it', how: 'html background, notification list, event card "attending", details rows, tag chips.', test: any(FILL) },
  { v: '#dce3ec', token: '--rs-page-deep', role: 'deeper tone of the page', how: 'section header band in the devices search.', test: FILL },
  { v: '#212529', token: '--rs-text', role: 'Bootstrap body text colour', how: 'color: #212529 (not #222).', test: COLOUR },
  { v: '#555', token: '--rs-text-soft', role: 'inactive tab label', how: 'color #555 on inactive tabs.', test: COLOUR },
  { v: '#f9f9f9', token: '--rs-surface-soft', role: 'hover row, zebra stripe, header band, inactive tab', how: 'background #f9f9f9.', test: FILL },
  { v: '#d9d9d9', token: '--rs-line', role: 'light rule', how: 'border* colour #d9d9d9 (also written #D9D9D9) between rows, sections, the language bar.', test: BORDER },
  { v: '#dee2e6', token: '--rs-line-bs', role: 'Bootstrap border colour', how: 'border colour #dee2e6 in components (cookie categories, share accordion).', test: BORDER },
  { v: '#6c757d', token: '--rs-muted', role: 'muted text or fill', how: 'color or background in #6c757d / $brand-muted: secondary text, selected multiselect option fill.', test: any(COLOUR, FILL, GLYPH) },
  { v: '#dc3545', token: '--rs-danger', role: 'error colour', how: 'border, text or fill in #dc3545 / $danger / $brand-danger: invalid fields, invalid tags.', test: any(COLOUR, FILL, BORDER) },
  { v: '#f45b69', token: '--rs-badge', role: 'notification badge fill', how: 'background of the bell badge ($brand-red).', test: FILL },
  { v: '#f45b69', token: '--rs-map-pin-hover', role: 'hovered map pin', how: '$map-pin-hover.', test: GLYPH },
  { v: '#0faca8', token: '--rs-panel-blue', role: 'blue-green content panel', how: '.panel__blue background.', test: FILL },
  { v: '#fff396', token: '--rs-map-cluster-small', role: 'map cluster, small', how: 'GroupMap cluster bubble.', test: FILL },
  { v: '#ffd16a', token: '--rs-map-cluster-medium', role: 'map cluster, medium', how: 'GroupMap cluster bubble.', test: FILL },
  { v: '#f18f01', token: '--rs-map-cluster-large', role: 'map cluster, large', how: 'GroupMap cluster bubble.', test: FILL },
  { v: '#21a453', token: '--rs-map-pin-yours', role: 'your group map pin', how: 'GroupMap pin fill.', test: GLYPH },
  { v: '#d0dae6', token: '--rs-info', role: 'info panel fill', how: 'background of the intro text panel.', test: FILL },
  { v: 'gray', token: '--rs-disabled', role: 'disabled button text and border', how: 'color: grey !important and border-color: grey on .disabled buttons.', test: any(COLOUR, BORDER) },
  { v: 'lightgrey', token: '--rs-placeholder', role: 'loading placeholder', how: 'color/background lightgrey on .vue-placeholder and .placeholder.', test: any(COLOUR, FILL) },
]

// ----------------------------------------------------- non-colour rules (by declaration)
const NONCOLOUR = [
  { token: '--rs-font-display', how: 'font-family inside the font-default mixin (h1, h2): var(--rs-font-display).', test: (d) => d.prop === 'font-family' && /font-family-third/.test(d.value) && /_type\.scss$/.test(d.file) },
  { token: '--rs-font-text', how: "font-family: $font-family-third / $font-family-sans-serif / 'Asap', sans-serif.", test: (d) => d.prop === 'font-family' && /font-family-third|font-family-sans-serif|'Asap'/.test(d.value) },
  { token: '--rs-font-form', how: "font-family: $font-family-second / 'Open Sans', sans-serif (inputs, pagination, entry forms).", test: (d) => d.prop === 'font-family' && /font-family-second|'Open Sans', (sans-serif)/.test(d.value) },
  { token: '--rs-heading-weight', how: 'font-weight: 700 !important in the font-default mixin only.', test: (d) => d.prop === 'font-weight' && /^700 !important$/.test(d.value) && /_type\.scss$/.test(d.file) },
  { token: '--rs-size-text', how: 'html/body font-size: 18px in _type.scss (only that one).', test: (d) => d.prop === 'font-size' && d.value === '18px' && /_type\.scss$/.test(d.file) },
  { token: '--rs-size-h1', how: 'h1 font-size: 40px !important (keep !important at the site).', test: (d) => d.prop === 'font-size' && /^40px/.test(d.value) && /_type\.scss$/.test(d.file) },
  { token: '--rs-line-h1', how: 'h1 line-height: 45px.', test: (d) => d.prop === 'line-height' && d.value === '45px' && /_type\.scss$/.test(d.file) },
  { token: '--rs-size-h2', how: 'h2 font-size: 28px !important.', test: (d) => d.prop === 'font-size' && /^28px/.test(d.value) && /_type\.scss$/.test(d.file) },
  { token: '--rs-line-h2', how: 'h2 line-height: 32px.', test: (d) => d.prop === 'line-height' && d.value === '32px' && /_type\.scss$/.test(d.file) },
  { token: '--rs-btn-size', how: 'font-size: 16px in the button rules of _buttons.scss.', test: (d) => d.prop === 'font-size' && d.value === '16px' && /_buttons\.scss$/.test(d.file) },
  { token: '--rs-btn-weight', how: 'font-weight: bold in the three button blocks of _buttons.scss (not the dropdown items).', test: (d) => d.prop === 'font-weight' && d.value === 'bold' && /_buttons\.scss$/.test(d.file) && d.line < 260 },
  { token: '--rs-btn-transform', how: 'text-transform: uppercase in _buttons.scss.', test: (d) => d.prop === 'text-transform' && d.value === 'uppercase' && /_buttons\.scss$/.test(d.file) },
  { token: '--rs-btn-tracking', how: 'letter-spacing: 1.2px in _buttons.scss.', test: (d) => d.prop === 'letter-spacing' && d.value === '1.2px' },
  { token: '--rs-nav-transform', how: 'text-transform: uppercase on the top-bar captions (> a:not(.btn)) in _navigation-bar.scss.', test: (d) => d.prop === 'text-transform' && d.value === 'uppercase' && /_navigation-bar\.scss$/.test(d.file) },
  { token: '--rs-nav-tracking', how: 'letter-spacing: 0.9px on the top-bar captions.', test: (d) => d.prop === 'letter-spacing' && d.value === '0.9px' },
  { token: '--rs-radius-control', how: 'border-radius: 0 in _forms.scss (inputs, selects).', test: (d) => d.prop === 'border-radius' && /^0( !important)?$/.test(d.value) && /_forms\.scss$/.test(d.file) },
  { token: '--rs-radius', how: 'border-radius: 0 anywhere else (buttons, cards, alerts, panels).', test: (d) => d.prop === 'border-radius' && /^0( !important)?$/.test(d.value) },
  { token: '--rs-rule-style', how: 'the word "dashed" in a divider: border-top: 3px var(--rs-rule-style) var(--rs-edge).', test: (d) => /^border/.test(d.prop) && /\bdashed\b/.test(d.value) },
  { token: '--rs-border-focus', how: 'the 3px focus border on inputs: border: var(--rs-border-focus) solid var(--rs-edge) (and 3px link underline on focus).', test: (d) => /^border/.test(d.prop) && /^3px solid/.test(d.value) && /_forms\.scss$|_type\.scss$|_multiselect\.scss$/.test(d.file) },
  { token: '--rs-nav-active-bar', how: 'the 7px bar under the current top-bar item (border-bottom: 7px solid). The 4px phone variant stays literal.', test: (d) => d.prop === 'border-bottom' && /^7px solid/.test(d.value) && /_navigation-bar\.scss$/.test(d.file) },
]

// ------------------------------------------------------------------- collection
const files = walkFiles(APP, (p) => (p.endsWith('.vue') || (p.endsWith('.scss') && p.includes('/assets/css/'))) && !p.endsWith('_tokens.scss'))

function selectorOf(lines, line) {
  for (let i = line - 1; i >= 0; i--) {
    if (/\{\s*$/.test(lines[i]) && !/^\s*(\/\/|\*)/.test(lines[i])) return lines[i].trim()
  }
  return ''
}

const byRole = new Map() // key -> { entry, sites[] }
const leave = new Map() // literal -> Map(file -> count)
const definitions = []
let total = 0

for (const f of files) {
  const rel = 'app/' + relative(APP, f)
  const lines = readFileSync(f, 'utf8').split('\n')
  for (const lit of fileLiterals(f)) {
    total++
    const vk = valueKey(lit.literal)
    const site = { prop: lit.prop, value: lit.value.replace(/\s*!important$/, '').trim(), sel: selectorOf(lines, lit.line), file: rel }
    const rule = RULES.find((r) => (r.v === '*' || r.v === vk) && r.test(site))
    if (!rule) {
      if (!leave.has(vk)) leave.set(vk, new Map())
      const m = leave.get(vk)
      m.set(rel, (m.get(rel) || 0) + 1)
      continue
    }
    if (rule.role === 'definition') {
      definitions.push(`${rel}:${lit.line}`)
      continue
    }
    const key = `${vk}\u0000${rule.token}\u0000${rule.role}`
    if (!byRole.has(key)) byRole.set(key, { value: vk, rule, sites: [], writtenAs: new Set() })
    const b = byRole.get(key)
    b.sites.push(`${rel}:${lit.line}`)
    if (lit.literal !== vk) b.writtenAs.add(lit.literal)
  }
}

const values = {}
for (const { value, rule, sites, writtenAs } of byRole.values()) {
  ;(values[value] ||= []).push({
    role: rule.role,
    token: rule.token,
    howToRecognise: rule.how,
    alsoWrittenAs: [...writtenAs].sort(byText),
    count: sites.length,
    examples: sites.slice(0, 5),
  })
}

// Non-colour declarations
const noncolour = {}
for (const f of files) {
  const rel = 'app/' + relative(APP, f)
  const src = readFileSync(f, 'utf8')
  const parts = f.endsWith('.vue') ? [] : [{ text: src, first: 1 }]
  if (f.endsWith('.vue')) {
    const m = [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    for (const x of m) parts.push({ text: x[1], first: src.slice(0, x.index + x[0].indexOf('>') + 1).split('\n').length })
  }
  for (const p of parts) {
    for (const d of declarations(p.text, p.first)) {
      const decl = { prop: d.prop, value: d.value.replace(/\s+/g, ' ').trim(), file: rel, line: d.line }
      const r = NONCOLOUR.find((n) => n.test(decl))
      if (!r) continue
      const e = (noncolour[r.token] ||= { token: r.token, howToRecognise: r.how, count: 0, examples: [] })
      e.count++
      if (e.examples.length < 5) e.examples.push(`${rel}:${decl.line} ${decl.prop}: ${decl.value}`)
    }
  }
}

const leaveList = [...leave.entries()]
  .map(([literal, m]) => ({ literal, count: [...m.values()].reduce((a, b) => a + b, 0), files: Object.fromEntries([...m.entries()].sort(([a], [b]) => byText(a, b))) }))
  .sort((a, b) => b.count - a.count)

// -------------------------------------------------------------- static sections
const composites = [
  { token: '--rs-shadow-panel', replaces: ['6px 6px 0 0 $black', '6px 6px 0 0 #222'], note: 'Panels, modals, table sections, .box-shadow-offset.' },
  { token: '--rs-shadow-box', replaces: ['5px 5px #222', '5px 5px 0 #222', '5px 5px 0 0 #222'], note: 'Boxes, cards, edit panels, stat cards. The proof reads all spellings as one shadow, so any of them becomes the token.' },
  { token: '--rs-shadow-btn', replaces: ['5px 5px 0 0 $black', '5px 5px 0 0 $black !important (keep !important at the site)'], note: 'Buttons only (_buttons.scss, nav buttons).' },
  { token: '--rs-shadow-chip', replaces: ['2px 2px 0 0 #222'], note: 'The group multiselect chip.' },
  { token: '--rs-shadow-panel-black', replaces: ['6px 6px 0 0 #000', '6px 6px 0 0 black'], note: 'The .card__content.panel, registration step and landing section: pure black, not ink.' },
  { token: '--rs-shadow-box-black', replaces: ['5px 5px #000', '5px 5px 0 0 #000'], note: 'Tab boxes in pure black.' },
  { token: '--rs-shadow-box-accent', replaces: ['5px 5px #0394a6'], note: '.ourtabs-brand.' },
  { token: '--rs-shadow-box-accent-soft', replaces: ['5px 5px 0 0 #4aaebc'], note: 'Light-teal cards (device search, edit-device tertiary button).' },
  { token: '--rs-shadow-btn-on-dark', replaces: ['5px 5px 0 0 $white'], note: '.btn-tertiary.' },
  { token: '--rs-shadow-btn-disabled', replaces: ['5px 5px 0 0 grey !important'], note: 'Disabled buttons. The keyword is "grey"; the value is #808080.' },
  { token: '--rs-shadow-overlay', replaces: ['0 4px 8px rgba(0, 0, 0, 0.15)'], note: 'LocationPicker suggestions, GroupMultiSelect dropdown.' },
  { token: '--rs-shadow-menu', replaces: ['0 12px 12px rgba(0, 0, 0, 0.15)'], note: 'The account dropdown.' },
  { token: '--rs-shadow-bar', replaces: ['2px 5px 5px rgba(0, 0, 0, 0.17)'], note: '.navbar-start.' },
  { token: '--rs-shadow-bar-left', replaces: ['-2px 5px 5px rgba(0, 0, 0, 0.17)'], note: 'Notification list scroll area.' },
  { token: '--rs-shadow-sheet', replaces: ['0 -10px 15px rgba(0, 0, 0, 0.4)'], note: 'The language switcher sheet.' },
  { token: '--rs-shadow-focus', replaces: ['0 0 0 0.25rem rgba(3, 148, 166, 0.25)'], note: 'Bootstrap\'s focus ring. Compiled by Bootstrap from $focus-ring-*; no site in our own CSS spells it, so the token is for modern and custom looks. Do not convert Bootstrap\'s rule.' },
  { token: 'focus border', replaces: ['border: 3px solid $black', 'border: 3px solid $black !important'], note: 'Form focus: border: var(--rs-border-focus) solid var(--rs-edge). Width and colour are separate tokens; there is no composite.' },
]

const alpha = [
  { literal: 'rgba($black, 0.5)', becomes: 'rgba(var(--rs-ink-rgb), 0.5)', where: '_buttons.scss focus ring: box-shadow: 0 0 0 0.2rem rgba($black, 0.5) !important' },
  { literal: 'rgba(34, 34, 34, 0.125)', becomes: 'rgba(var(--rs-ink-rgb), 0.125)', where: '_entry.scss .entry-panel border' },
  { literal: 'rgba(0, 0, 0, x)', becomes: 'rgba(var(--rs-black-rgb), x)', where: 'Seven shadows and one border: _notifications.scss, _navigation-bar.scss, LocationPicker, LocaleSwitcher, GroupMultiSelect, networks/[id]/index.vue, TusImageUpload. Black, never ink-rgb: ink would shift 34 levels.' },
  { literal: 'rgba(255, 255, 255, 0.75)', becomes: 'rgba(var(--rs-on-dark-rgb), 0.75)', where: 'CookieConsent.vue text on the dark bar' },
  { literal: 'rgba(#fff, .85)', becomes: '(leave)', where: '_variables.scss $toast-background-color: Bootstrap consumes it at compile time.' },
  { note: 'Always the comma form rgba(var(--rs-x-rgb), a). Never rgb(var(--x) / a): Bootstrap needs commas and one syntax per token.' },
]

const risky = [
  { site: '_buttons.scss state blocks (about 40 declarations across rest, hover, focus, active, disabled; !important everywhere)', treatment: 'Convert declaration by declaration and run check.mjs _buttons.scss after each block. Split $white by role: background of the button face -> --rs-paper; text after hover/focus/active on a dark fill -> --rs-on-dark; border on tertiary -> --rs-on-dark. Keep every !important. `grey` -> --rs-disabled / --rs-shadow-btn-disabled. Human sign-off on this file.' },
  { site: 'lighten($brand-orange, 25%) in _forms.scss:117', treatment: 'Replace the whole call with var(--rs-highlight-wash) (#fff2df, the value the build compiles; the unminified Sass result rgb(255, 241.8, 222.5) rounds to the same colour).' },
  { site: 'darken($blue, 10%) in _footer.scss:33', treatment: 'Replace the whole call with var(--rs-link-blue-hover) (#0062cc). $blue itself in nav and footer -> --rs-link-blue.' },
  { site: '#4d4d52 and #f3f3f5 in _footer.scss', treatment: '--rs-footer-text and --rs-footer-bg. The comment says darken(#f3f3f5, 40%): the literal is what ships.' },
  { site: 'The seven rgba(0,0,0,x) shadows and rgba(34,34,34,.125) (_notifications:31, _navigation-bar:539 and 595, LocationPicker:275, LocaleSwitcher:163, GroupMultiSelect:182, networks/[id]/index.vue:300, TusImageUpload:328; _entry.scss:11)', treatment: 'Black uses --rs-black-rgb, never --rs-ink-rgb. Where the whole shadow has a token (overlay, menu, bar, bar-left, sheet) use it; otherwise keep the geometry and tokenise the colour only.' },
  { site: 'var(--bs-primary, #0394a6) in ImpactStats.vue:234 and GroupDevicesSummary.vue:276', treatment: 'var(--bs-primary, var(--rs-accent-text)): keeps Bootstrap\'s property first, so the text and the cascade are unchanged. var(--bs-tertiary-bg, #f8f9fa) in GroupsTable.vue:546 stays literal (a Bootstrap-derived fallback).' },
  { site: 'border-color: #000 transparent transparent (multiselect arrows, sort carets)', treatment: 'Three-value border-color: tokenise the colour word only: var(--rs-black) transparent transparent. These are glyphs, so --rs-black, not --rs-edge-black.' },
  { site: '.edit-panel in both _edit.scss and an unscoped <style> in ProfileTabs.vue', treatment: 'Two copies of one rule leak globally. Convert both identically (same tokens, same order) and run check.mjs on both files; they must stay in agreement.' },
  { site: '$map-* in GroupMap.vue (consumed through @use ../../assets/css/variables)', treatment: 'Replace with var(--rs-map-*) and, once nothing else needs it, drop the @use. $map-pin-hover and $brand-red are the same colour but different roles: --rs-map-pin-hover vs --rs-badge.' },
  { site: ':deep() third-party overrides (datepicker .mx-*, multiselect, Quill, leaflet-geocoder; about 20)', treatment: 'Selectors stay exactly as written. Only values change. The proof compares :deep(...) as text, so a typo in a selector shows up.' },
  { site: '!important rules (59 in components)', treatment: 'Leave !important at the site, outside the token. The check compares it.' },
  { site: '@extend .btn-primary consumers (.btn-outline-primary, .btn-checkbox), @extend .text-white / .text-dark', treatment: 'Never touch the selector or the @extend; only values inside the rule.' },
  { site: 'SVG fills: LocaleSwitcher.vue:114, EventForm.vue:638 and 675, GroupForm.vue:514, NotificationCard.vue:95, EventShareStatsModal.vue:112 and 156, IconAdmin, ~40 fill:rgb(3,148,166) in CalendarsTab.vue', treatment: 'In the template, not a <style> block, so the style proof cannot see them: replace fill="#0394a6" by a class (.rs-fill-accent { fill: var(--rs-accent) }); rgb(3,148,166) is the same teal. Check the page visually.' },
  { site: 'Hex in JS (StatsShareImage canvas, GroupMap divIcon strings, DashboardTalkTopic #${category.color}, category.vue reliability colours) and inside <img src=*.svg> doodles', treatment: 'Cannot see custom properties: leave, list in docs as "does not follow a theme".' },
  { site: 'Bootstrap-consumed Sass variables ($primary, $black, $warning, $blue, $info, $success, $danger, $body-bg, $input-bg, ... in _variables.scss)', treatment: 'Stay literal so Bootstrap compiles byte-identical output. The theme reaches Bootstrap through the --bs-* mapping block in _bootstrap.scss.' },
  { site: '#fff as surface versus as text on a dark fill', treatment: 'Decide per declaration, by property and by what sits behind it: background -> --rs-paper (--rs-nav-bg for the bar); color/fill/stroke on a dark or teal fill -> --rs-on-dark; border on an active tab -> --rs-paper.' },
  { site: '#222 versus #000 versus #212529', treatment: 'Three colours, three token families: --rs-ink/--rs-edge, --rs-black/--rs-edge-black, --rs-text. Never map #000 to ink or the body text to ink.' },
]

const bootstrapOwned = [
  'Sass variables Bootstrap consumes stay literal: $blue, $primary, $warning, $info, $success, $danger, $body-bg, $table-bg, $input-bg, $nav-tabs-link-active-bg, $dropdown-bg, $pagination-bg, $card-bg, $accordion-bg, $popover-bg, $modal-content-bg, $list-group-bg, $thumbnail-bg, $offcanvas-bg-color, $toast-background-color.',
  'Hex inside data URIs (form-select arrow, checkbox tick) and inside url(...) strings: cannot be a var().',
  'Colours Bootstrap compiles from its own variables (.form-check-input:checked, .form-control:focus border #81cad3 and shadow, .btn-primary --bs-btn-* blocks, .dropdown-item.active, .nav-pills, .progress-bar).',
]

const map = {
  generatedBy: 'scripts/theme-proof/build-token-map.mjs',
  summary: { colourSites: total, converted: [...byRole.values()].reduce((a, b) => a + b.sites.length, 0), definitions: definitions.length, leaveAsLiteral: leaveList.reduce((a, b) => a + b.count, 0) },
  howToRead: [
    'A converter works one declaration at a time. Find the literal (or Sass colour variable) under "values", then pick the entry whose howToRecognise matches the declaration (property, selector, what sits behind it).',
    'Replace only the colour; keep the property, the width, the !important and the order. Composite shadows are replaced as a whole value.',
    'After each file: node scripts/theme-proof/check.mjs <file>, then npm run theme:allowlist.',
  ],
  values,
  noncolour: Object.values(noncolour),
  composites,
  alpha,
  leaveAsLiteral: leaveList,
  risky,
  doNotConvert: bootstrapOwned,
  definitions: { file: 'app/assets/css/_variables.scss', count: definitions.length },
}
writeFileSync(join(OUT, 'token-map.json'), JSON.stringify(map, null, 2) + '\n')

// ------------------------------------------------------------------ markdown
const md = []
md.push('# Token map: literal -> token, by role', '')
md.push('Generated by `scripts/theme-proof/build-token-map.mjs` from `token-map.json` and the current stylesheets. Do not edit by hand; edit the rules in the script and rerun it.', '')
md.push('## How to use it', '')
map.howToRead.forEach((l) => md.push(`- ${l}`))
md.push('', `${map.summary.colourSites} colour sites in the partials and component styles: ${map.summary.converted} have a token, ${map.summary.definitions} are Sass variable definitions that stay, ${map.summary.leaveAsLiteral} stay literal.`, '')
md.push('A Sass colour variable is converted like the value it holds ($black is #222, $white is #fff, $brand and $primary are #0394a6, $brand-orange and $warning are #ffbe5f, and so on; see "also written as").', '')
md.push('## Colours by value', '')
for (const [value, entries] of Object.entries(values).sort((a, b) => b[1].reduce((x, y) => x + y.count, 0) - a[1].reduce((x, y) => x + y.count, 0))) {
  md.push(`### ${value}`, '')
  md.push('| Role | Token | How to recognise it | Also written | Sites | Examples |', '|---|---|---|---|---|---|')
  for (const e of entries) md.push(`| ${e.role} | \`${e.token}\` | ${e.howToRecognise} | ${e.alsoWrittenAs.map((x) => '`' + x + '`').join(', ')} | ${e.count} | ${e.examples.map((x) => '`' + x.replace('app/', '') + '`').join(', ')} |`)
  md.push('')
}
md.push('## Type, shape and chrome', '', '| Token | How to recognise it | Sites | Examples |', '|---|---|---|---|')
for (const e of map.noncolour) md.push(`| \`${e.token}\` | ${e.howToRecognise} | ${e.count} | ${e.examples.slice(0, 3).map((x) => '`' + x.replace('app/', '') + '`').join('<br>')} |`)
md.push('', '## Composite tokens (whole values)', '', '| Token | Replaces (exact forms) | Note |', '|---|---|---|')
for (const c of composites) md.push(`| \`${c.token}\` | ${c.replaces.map((x) => '`' + x + '`').join('<br>')} | ${c.note} |`)
md.push('', '## Alpha forms', '', '| Literal | Becomes | Where |', '|---|---|---|')
for (const a of alpha) md.push(a.note ? `| | | ${a.note} |` : `| \`${a.literal}\` | \`${a.becomes}\` | ${a.where} |`)
md.push('', '## Leave as literal', '', 'Greys, tints and one-offs that carry no brand identity stay as written for now. They are in the allowlist; a new one fails the guard.', '', '| Literal | Sites | Files |', '|---|---|---|')
for (const l of leaveList) md.push(`| \`${l.literal}\` | ${l.count} | ${Object.entries(l.files).map(([f, n]) => `${f.replace('app/', '')}${n > 1 ? ` (${n})` : ''}`).join(', ')} |`)
md.push('', '## Not converted because Bootstrap or the browser owns them', '')
bootstrapOwned.forEach((l) => md.push(`- ${l}`))
md.push('', '## Risky sites and how to treat each', '', '| Site | Treatment |', '|---|---|')
for (const r of risky) md.push(`| ${r.site} | ${r.treatment} |`)
md.push('')
writeFileSync(join(OUT, 'TOKEN-MAP.md'), md.join('\n'))
console.log(JSON.stringify(map.summary))
console.log('unmatched noncolour tokens:', NONCOLOUR.filter((n) => !noncolour[n.token]).map((n) => n.token).join(', ') || 'none')
