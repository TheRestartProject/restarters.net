// @vitest-environment node
import { createRequire } from 'node:module'
import { join } from 'node:path'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import { loadTokens, CLIENT } from '../../scripts/theme-proof/lib.mjs'
import { contrast } from '../../app/utils/themeColours.js'

const APP = join(CLIENT, 'app')
const FILE = join(APP, 'assets/css/_theme-modern.scss')
// Sass writes the attribute value without its quotes.
const STARTS = /^html\[data-rs-theme=("?)modern\1\]/
const ROOT = /^html\[data-rs-theme=("?)modern\1\]$/

const sass = createRequire(join(CLIENT, 'package.json'))('sass')
const root = postcss.parse(sass.compile(FILE, { silenceDeprecations: ['import'] }).css)

// Every rule, with the at-rule (media query) it sits in left out of the way.
function rules() {
  const found = []
  root.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return
    found.push(rule)
  })
  return found
}

describe('the modern look stylesheet', () => {
  it('has only rules, and every selector starts with html[data-rs-theme="modern"]', () => {
    const bad = []
    for (const rule of rules()) {
      for (const sel of rule.selectors) {
        if (!STARTS.test(sel)) bad.push(sel)
      }
    }
    expect(bad).toEqual([])
    const atRules = []
    root.walkAtRules((a) => {
      if (!['media', 'supports', 'charset'].includes(a.name)) atRules.push(a.name)
    })
    expect(atRules, 'no @font-face or @keyframes here: the font is declared in restarters.scss').toEqual([])
  })

  it('sets --rs-* tokens only in its first block', () => {
    const [first, ...rest] = rules()
    expect(first.selector).toMatch(ROOT)
    const stray = []
    for (const rule of rest) {
      rule.walkDecls(/^--rs-/, (d) => stray.push(`${rule.selector} { ${d.prop} }`))
    }
    expect(stray).toEqual([])
  })

  it('sets only tokens that exist, so a typo cannot silently do nothing', () => {
    const known = loadTokens(APP)
    const [first] = rules()
    const unknown = []
    first.walkDecls(/^--rs-/, (d) => {
      if (!Object.hasOwn(known, d.prop)) unknown.push(d.prop)
    })
    expect(unknown).toEqual([])
  })

  it('writes no colour that a group may override as a literal inside a rule', () => {
    // The group's accent and highlight reach the page through inline --rs-*
    // properties; a literal brand colour in a rule would shut them out.
    const brand = ['#0394a6', '#006f80', '#00505c', '#004653', '#ffbe5f', '#e3f3f5', '#c7e6ea', '#7cc1cc']
    const found = []
    for (const rule of rules().slice(1)) {
      rule.walkDecls((d) => {
        for (const c of brand) if (d.value.toLowerCase().includes(c)) found.push(`${rule.selector} { ${d.prop}: ${d.value} }`)
      })
    }
    expect(found).toEqual([])
  })
})

// The text pairs the look relies on, read from the tokens it sets.
describe('the status tokens in both looks', () => {
  const classic = loadTokens(APP)
  const pairs = ['waiting', 'unsent', 'sent', 'quiet']

  it.each(pairs)('classic %s text reads on its background at 4.5:1 or better', (name) => {
    expect(contrast(classic[`--rs-status-${name}-text`], classic[`--rs-status-${name}`])).toBeGreaterThanOrEqual(4.5)
  })

  it('classic keeps the pale backgrounds the saved-work screens were designed with', () => {
    expect([classic['--rs-status-waiting'], classic['--rs-status-unsent'], classic['--rs-status-sent'], classic['--rs-status-quiet']]).toEqual(['#ffefb8', '#fbd9d5', '#d6efd8', '#e4e7ea'])
  })
})

describe('the modern look colours', () => {
  const tokens = {}
  const [first] = rules()
  first.walkDecls(/^--rs-/, (d) => {
    tokens[d.prop] = d.value
  })
  const t = (name) => tokens[name]

  const textPairs = [
    ['ink on paper', '--rs-ink', '--rs-paper'],
    ['ink on page', '--rs-ink', '--rs-page'],
    ['ink on wash', '--rs-ink', '--rs-accent-wash'],
    ['ink on soft teal', '--rs-ink', '--rs-accent-soft'],
    ['ink on amber', '--rs-highlight-on', '--rs-highlight'],
    ['ink on amber tint', '--rs-ink', '--rs-highlight-tint'],
    ['white on deep teal (main button, filled)', '--rs-on-dark', '--rs-link'],
    ['white on deep teal, hovered', '--rs-on-dark', '--rs-link-hover'],
    ['white on deep teal, pressed', '--rs-on-dark', '--rs-accent-deep'],
    ['deep teal link on paper', '--rs-link', '--rs-paper'],
    ['deep teal link on page', '--rs-link', '--rs-page'],
    ['deep teal link on wash', '--rs-link', '--rs-accent-wash'],
    ['deep teal link hover on page', '--rs-link-hover', '--rs-page'],
    ['muted on paper', '--rs-muted', '--rs-paper'],
    ['muted on page', '--rs-muted', '--rs-page'],
    ['muted on soft surface', '--rs-muted', '--rs-surface-soft'],
    ['muted on wash (a disabled outline button on the item form)', '--rs-muted', '--rs-accent-wash'],
    ['ink on wash (host chip, newly added banner)', '--rs-ink', '--rs-accent-wash'],
    ['soft text on page', '--rs-text-soft', '--rs-page'],
    ['danger on paper', '--rs-danger', '--rs-paper'],
    ['white on danger (badge)', '--rs-on-dark', '--rs-danger'],
    ['white on success (badge)', '--rs-on-dark', '--rs-success'],
    ['footer text on footer', '--rs-footer-text', '--rs-footer-bg'],
    ['waiting text on its background', '--rs-status-waiting-text', '--rs-status-waiting'],
    ['not-sent text on its background', '--rs-status-unsent-text', '--rs-status-unsent'],
    ['all-sent text on its background', '--rs-status-sent-text', '--rs-status-sent'],
    ['neutral text on its background', '--rs-status-quiet-text', '--rs-status-quiet'],
  ]

  it.each(textPairs)('%s reads at 4.5:1 or better', (_name, fg, bg) => {
    expect(contrast(t(fg), t(bg))).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps the brand teal for marks: 3:1 on the surfaces it is drawn on', () => {
    for (const bg of ['--rs-paper', '--rs-page', '--rs-accent-wash']) {
      expect(contrast(t('--rs-accent'), t(bg))).toBeGreaterThanOrEqual(3)
    }
  })
})

// Things a reviewer found by looking at the pages. Each is a property of the
// compiled stylesheet, read from the rules that carry it.
describe('the modern look, after review', () => {
  // The declarations of every rule with a selector containing all of the parts
  // (a media query the rule sits in is named by `inMedia`).
  const declsFor = (parts, inMedia = null) => {
    const out = []
    for (const rule of rules()) {
      if (inMedia && !(rule.parent?.type === 'atrule' && rule.parent.params.includes(inMedia))) continue
      if (!inMedia && rule.parent?.type === 'atrule') continue
      if (!rule.selectors.some((s) => parts.every((p) => s.includes(p)))) continue
      rule.walkDecls((d) => out.push([d.prop, d.value.replace(/\s*!important/, '')]))
    }
    return out
  }
  const last = (parts, prop, inMedia) => declsFor(parts, inMedia).filter(([p]) => p === prop).pop()?.[1]
  const first = (parts, prop, inMedia) => declsFor(parts, inMedia).find(([p]) => p === prop)?.[1]
  const px = (v) => parseFloat(v)

  it('gives the saved-work screens the modern shape: rounded photo buttons, a chip for the row mark', () => {
    const button = ['.device-photo-picker__button']
    expect(last(button, 'border-radius')).toBe('var(--rs-radius-control)')
    expect(last(button, 'border')).toMatch(/^1\.5px solid/)
    expect(last(['.device-photo-picker__button', ':focus-within'], 'outline')).toMatch(/var\(--rs-ink\)/)
    expect(last(['.device-photo-picker__remove'], 'border-radius')).toBe('var(--rs-radius-control)')
    expect(last(['.device-sync-mark__line'], 'border-radius')).toBe('999px')
  })

  it('draws the footer language button as a rounded outline control, and pins its menu to the right', () => {
    const toggle = ['.language-bar', 'dropdown-toggle']
    expect(last(toggle, 'border-radius')).toBe('8px')
    expect(last(toggle, 'border')).toMatch(/^1\.5px solid/)
    expect(px(last(toggle, 'min-height'))).toBeGreaterThanOrEqual(44)
    expect(last(toggle, 'margin')).toBe('12px')
    expect(last(['.language-bar', '.dropdown-menu'], 'right')).toBe('0')
    expect(last(['.language-bar', '.dropdown-menu'], 'left')).toBe('auto')
  })

  it('does not put white text on the pale item form: the tertiary button is an outline', () => {
    for (const sel of ['.btn-tertiary', '.btn-tertiary:hover', '.btn-tertiary:focus']) {
      const color = first([sel], 'color')
      expect(color, sel).not.toBe('var(--rs-on-dark)')
      expect(color, sel).toBe('var(--rs-link)')
    }
  })

  it('keeps the label of a disabled button readable: full opacity, muted ink', () => {
    expect(last(['.btn-outline-secondary:disabled'], 'opacity')).toBe('1')
    expect(last(['.btn-outline-secondary:disabled'], 'color')).toBe('var(--rs-muted)')
    expect(last(['.btn-primary:disabled'], 'opacity')).toBe('1')
  })

  it('shows the dashboard "newly added" link as an info alert, not a dark slab', () => {
    const rule = ['.new-highlight']
    expect(last(rule, 'background-color')).toBe('var(--rs-accent-wash)')
    expect(last(rule, 'color')).toBe('var(--rs-ink)')
    expect(last(rule, 'border-radius')).toBe('8px')
    expect(last(rule, 'border-inline-start')).toMatch(/^4px solid/)
    expect(last(rule, 'height')).toBeUndefined()
    expect(last(rule, 'line-height')).toBe('1.4')
  })

  it('sets the labels the translations write in capitals in sentence case', () => {
    for (const parts of [['event-actions-dropdown', '.dropdown-toggle'], ['.device-form h3'], ['event-devices', ' b']]) {
      expect(first(parts, 'text-transform'), parts.join(' ')).toBe('lowercase')
      expect(last([...parts, '::first-letter'], 'text-transform'), parts.join(' ')).toBe('uppercase')
    }
  })

  it('sets no text smaller than 12px', () => {
    const small = []
    for (const rule of rules()) {
      rule.walkDecls('font-size', (d) => {
        const m = /^(\d+(?:\.\d+)?)px$/.exec(d.value)
        if (m && Number(m[1]) < 12) small.push(`${rule.selector} { font-size: ${d.value} }`)
      })
    }
    expect(small).toEqual([])
  })

  it('makes "Add new event" the filled button and "Download event list" the outline one', () => {
    const exp = ['group-events-export']
    const add = ['group-events-add']
    expect(first(exp, 'color')).toBe('var(--rs-link)')
    expect(first(exp, 'background')).toBe('transparent')
    expect(first(add, 'color')).toBe('var(--rs-on-dark)')
    expect(first(add, 'background')).toBe('var(--rs-link)')
  })

  it('gives the icon-only calendar buttons a wash fill, a deep teal mark and a 44px target', () => {
    const cal = ['group-events-calendar']
    expect(last(cal, 'background')).toBe('var(--rs-accent-wash)')
    expect(last(cal, 'color')).toBe('var(--rs-link)')
    expect(px(last(cal, 'min-width'))).toBeGreaterThanOrEqual(44)
  })

  it('gives collapsible headers a pressed state and a 48px row', () => {
    expect(px(last(['.collapsible-section__header'], 'min-height', '767.98px'))).toBeGreaterThanOrEqual(48)
    expect(last(['.collapsible-section__header:active'], 'background', '767.98px')).toBe('var(--rs-accent-wash)')
  })

  it('writes the host label as a chip and the sign-in heading with the title mark', () => {
    expect(last(['.host-label'], 'border-radius')).toBe('999px')
    expect(last(['.host-label'], 'background')).toBe('var(--rs-accent-wash)')
    expect(last(['.card__login', 'legend::before'], 'background')).toBe('var(--rs-highlight)')
    expect(last(['.attendee-remove-btn'], 'min-width')).toBe('44px')
  })
})
