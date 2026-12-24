import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/theme-colours.json'
import {
  SURFACES,
  contrast,
  deriveTheme,
  isAcceptableAccent,
  isAcceptableHighlight,
  parseHex,
  themeProperties,
} from '../../app/utils/themeColours.js'

const CLASSIC = { page: '#f5f7fa', paper: '#ffffff', ink: '#222222' }
const AWKWARD = ['#ffff00', '#ffd1dc', '#000000', '#fefefe', '#808080', '#0394a6', '#c2410c', '#7c3aed']
const HEX = /^#[0-9a-f]{6}$/
const TRIPLE = /^\d+, \d+, \d+$/

// accent-on / highlight-on: the better of white and the ink; at least 4.5
// whenever either can reach it.
function expectBestText(on, fill, ink) {
  const best = Math.max(contrast('#ffffff', fill), contrast(ink, fill))

  expect(contrast(on, fill)).toBeCloseTo(best, 5)

  if (best >= 4.5) {
    expect(contrast(on, fill)).toBeGreaterThanOrEqual(4.5)
  }
}

describe('utils/themeColours', () => {
  describe('parseHex and contrast', () => {
    it('reads six and three digit hex in either case', () => {
      expect(parseHex('#0394a6')).toEqual([3, 148, 166])
      expect(parseHex('#0394A6')).toEqual([3, 148, 166])
      expect(parseHex('#fa0')).toEqual([255, 170, 0])
    })

    it.each(['', 'red', '#12345', '#gggggg', null, undefined, 12])('refuses %s', (value) => {
      expect(parseHex(value)).toBeNull()
    })

    it('computes WCAG contrast', () => {
      expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
      expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5)
      expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2)
      expect(contrast('#ffffff', '#767676')).toBeCloseTo(4.54, 2)
    })

    it('is 0 when either side is not a colour', () => {
      expect(contrast('nope', '#ffffff')).toBe(0)
    })
  })

  describe('acceptance rules (shared fixture)', () => {
    it.each(fixture.colours)('$hex: accent $accentOk, highlight $highlightOk', ({ hex, accentOk, highlightOk }) => {
      expect(isAcceptableAccent(hex)).toBe(accentOk)
      expect(isAcceptableHighlight(hex)).toBe(highlightOk)
    })

    it('has the boundary cases on both sides', () => {
      const find = (hex) => fixture.colours.find((c) => c.hex === hex)

      expect(find('#949494').accentOk).toBe(true)
      expect(find('#959595').accentOk).toBe(false)
      expect(find('#e6e6e6').highlightOk).toBe(false)
      expect(find('#e5e5e5').highlightOk).toBe(true)
    })
  })

  describe.each(AWKWARD)('deriveTheme(accent and highlight %s)', (colour) => {
    const theme = deriveTheme({ accent: colour, highlight: colour }, CLASSIC)

    it('gives only plain hex or rgb triples (shadows aside)', () => {
      for (const [name, value] of Object.entries(theme)) {
        if (name.startsWith('--rs-shadow-')) {
          continue
        }

        expect(value, name).toMatch(name.endsWith('-rgb') ? TRIPLE : HEX)
      }
    })

    it('never uses colour-mix or relative colours', () => {
      expect(JSON.stringify(theme)).not.toMatch(/color-mix|from |calc\(/)
    })

    it('makes a link that reads on the page and on paper', () => {
      expect(contrast(theme['--rs-link'], CLASSIC.page)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme['--rs-link'], CLASSIC.paper)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme['--rs-link-hover'], CLASSIC.page)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme['--rs-accent-text'], CLASSIC.page)).toBeGreaterThanOrEqual(4.5)
    })

    it('makes the hover link no lighter than the link', () => {
      const lum = (hex) => parseHex(hex).reduce((a, b) => a + b, 0)
      expect(lum(theme['--rs-link-hover'])).toBeLessThanOrEqual(lum(theme['--rs-link']))
    })

    it('puts the better of white and ink on the accent, the soft accent and the highlight', () => {
      expectBestText(theme['--rs-accent-on'], theme['--rs-accent'], CLASSIC.ink)
      expectBestText(theme['--rs-accent-soft-on'], theme['--rs-accent-soft'], CLASSIC.ink)
      expectBestText(theme['--rs-highlight-on'], theme['--rs-highlight'], CLASSIC.ink)
    })

    it('keeps the rgb twins in step with their hex', () => {
      expect(theme['--rs-accent-rgb']).toBe(parseHex(theme['--rs-accent']).join(', '))
      expect(theme['--rs-link-rgb']).toBe(parseHex(theme['--rs-link']).join(', '))
      expect(theme['--rs-link-hover-rgb']).toBe(parseHex(theme['--rs-link-hover']).join(', '))
      expect(theme['--rs-highlight-rgb']).toBe(parseHex(theme['--rs-highlight']).join(', '))
    })

    it('tints toward the paper', () => {
      for (const name of ['--rs-accent-soft', '--rs-accent-wash', '--rs-accent-edge', '--rs-highlight-wash', '--rs-highlight-tint']) {
        const base = name.startsWith('--rs-highlight') ? theme['--rs-highlight'] : theme['--rs-accent']
        expect(contrast(theme[name], CLASSIC.paper), name).toBeLessThanOrEqual(contrast(base, CLASSIC.paper) + 1e-9)
      }
    })

    it('puts the accent into the shadows and the focus ring', () => {
      expect(theme['--rs-shadow-box-accent']).toBe(`5px 5px 0 0 ${theme['--rs-accent']}`)
      expect(theme['--rs-shadow-box-accent-soft']).toBe(`5px 5px 0 0 ${theme['--rs-accent-soft']}`)
      expect(theme['--rs-shadow-focus']).toBe(`0 0 0 0.25rem rgba(${theme['--rs-accent-rgb']}, 0.25)`)
    })
  })

  describe('links read on both pages whichever look they were derived for', () => {
    it.each(['#ffff00', '#eb28f3', '#00833d', '#0394a6'])('%s', (accent) => {
      for (const surfaces of Object.values(SURFACES)) {
        const theme = deriveTheme({ accent }, surfaces)

        for (const name of ['--rs-link', '--rs-link-hover', '--rs-accent-text']) {
          expect(contrast(theme[name], SURFACES.classic.page), name).toBeGreaterThanOrEqual(4.5)
          expect(contrast(theme[name], SURFACES.modern.page), name).toBeGreaterThanOrEqual(4.5)
        }
      }
    })
  })

  it('text on the soft accent is chosen for the soft accent, not copied from the accent', () => {
    const theme = deriveTheme({ accent: '#7d7d96' }, CLASSIC)

    expect(theme['--rs-accent-on']).toBe('#ffffff')
    expect(theme['--rs-accent-soft-on']).toBe('#222222')
  })

  describe('the modern look', () => {
    it.each(AWKWARD)('keeps %s readable against modern surfaces too', (colour) => {
      const theme = deriveTheme({ accent: colour, highlight: colour }, SURFACES.modern)

      expect(contrast(theme['--rs-link'], SURFACES.modern.page)).toBeGreaterThanOrEqual(4.5)
      expectBestText(theme['--rs-accent-on'], theme['--rs-accent'], SURFACES.modern.ink)
    })
  })

  describe('the classic colours given as input', () => {
    const theme = deriveTheme({ accent: '#0394a6', highlight: '#ffbe5f' }, CLASSIC)

    it('keep the classic accent, highlight and their text colours', () => {
      expect(theme['--rs-accent']).toBe('#0394a6')
      expect(theme['--rs-accent-rgb']).toBe('3, 148, 166')
      expect(theme['--rs-accent-on']).toBe('#222222')
      expect(theme['--rs-highlight']).toBe('#ffbe5f')
      expect(theme['--rs-highlight-rgb']).toBe('255, 190, 95')
      expect(theme['--rs-highlight-on']).toBe('#222222')
    })

    // The classic teal is 3.4:1 on the classic page, which is not a readable
    // link. Custom colours always get a readable one; the untouched classic look
    // never goes through deriveTheme.
    it('still get a readable, darker link', () => {
      expect(theme['--rs-link']).not.toBe('#0394a6')
      expect(contrast('#0394a6', CLASSIC.page)).toBeLessThan(4.5)
      expect(contrast(theme['--rs-link'], CLASSIC.page)).toBeGreaterThanOrEqual(4.5)
    })

    it('tint the highlight within a few units of the classic washes', () => {
      const near = (a, b) => parseHex(a).every((c, i) => Math.abs(c - parseHex(b)[i]) <= 2)

      expect(near(theme['--rs-highlight-wash'], '#fff2df')).toBe(true)
      expect(near(theme['--rs-highlight-tint'], '#fff4e4')).toBe(true)
      expect(near(theme['--rs-accent-wash'], '#cdeaee')).toBe(true)
      expect(near(theme['--rs-accent-edge'], '#81cad3')).toBe(true)
    })
  })

  describe('only the colours given', () => {
    it('gives no highlight keys for an accent alone', () => {
      const keys = Object.keys(deriveTheme({ accent: '#c2410c' }, CLASSIC))

      expect(keys.length).toBeGreaterThan(5)
      expect(keys.filter((k) => k.includes('highlight'))).toEqual([])
    })

    it('gives no accent or link keys for a highlight alone', () => {
      const keys = Object.keys(deriveTheme({ highlight: '#ffd1dc' }, CLASSIC))

      expect(keys.length).toBeGreaterThan(3)
      expect(keys.filter((k) => /accent|link|shadow/.test(k))).toEqual([])
    })

    it('gives nothing for nothing, or for something that is not a colour', () => {
      expect(deriveTheme({}, CLASSIC)).toEqual({})
      expect(deriveTheme(undefined, CLASSIC)).toEqual({})
      expect(deriveTheme({ accent: 'teal', highlight: null }, CLASSIC)).toEqual({})
    })
  })

  describe('themeProperties', () => {
    it('is empty without colours', () => {
      expect(themeProperties(null, 'classic')).toEqual({})
    })

    it('keeps the shadows in classic', () => {
      expect(Object.keys(themeProperties({ accent: '#c2410c' }, 'classic'))).toContain('--rs-shadow-box-accent')
    })

    it('leaves modern its own elevation and focus ring', () => {
      const names = Object.keys(themeProperties({ accent: '#c2410c' }, 'modern'))

      expect(names).toContain('--rs-accent')
      expect(names.filter((n) => n.startsWith('--rs-shadow-'))).toEqual([])
    })
  })
})
