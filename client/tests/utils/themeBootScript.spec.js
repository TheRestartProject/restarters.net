import { describe, expect, it } from 'vitest'
import { themeBootScript } from '../../app/utils/themeBootScript.js'
import { deriveTheme, SURFACES } from '../../app/utils/themeColours.js'

// Evaluates the real string against a fake document and localStorage, as the
// browser would before the app mounts.
function run(saved = {}) {
  const attrs = {}
  const style = {}
  const document = {
    documentElement: {
      style: { setProperty: (name, value) => { style[name] = value } },
      setAttribute: (name, value) => { attrs[name] = value },
    },
  }
  const localStorage = { getItem: (key) => (key in saved ? saved[key] : null) }

  new Function('document', 'localStorage', themeBootScript)(document, localStorage)

  return { attrs, style }
}

const site = (extra = {}) => JSON.stringify({
  theme: { preset: 'modern', accent: '#c2410c' },
  properties: { '--rs-accent': '#c2410c', '--rs-accent-rgb': '194, 65, 12', '--rs-shadow-focus': '0 0 0 0.25rem rgba(194, 65, 12, 0.25)' },
  ...extra,
})

describe('utils/themeBootScript (first paint)', () => {
  it('leaves the page classic with nothing saved', () => {
    expect(run()).toEqual({ attrs: {}, style: {} })
  })

  it('is a plain inline script with no external file', () => {
    expect(themeBootScript).not.toMatch(/import |require\(|src=/)
    expect(themeBootScript.length).toBeLessThan(2500)
  })

  it('applies the person\'s explicit choice', () => {
    expect(run({ restarters_theme: 'modern' }).attrs).toEqual({ 'data-rs-theme': 'modern' })
    expect(run({ restarters_theme: 'classic' }).attrs).toEqual({})
  })

  it('applies the saved site look when nothing was chosen', () => {
    expect(run({ restarters_site_theme: site() }).attrs['data-rs-theme']).toBe('modern')
  })

  it('lets the choice beat the site\'s preset', () => {
    expect(run({ restarters_theme: 'classic', restarters_site_theme: site() }).attrs['data-rs-theme']).toBeUndefined()
  })

  it('applies the saved site colours, already derived, and marks the page custom', () => {
    const { attrs, style } = run({ restarters_site_theme: site({ theme: { preset: 'classic' } }) })

    expect(style['--rs-accent']).toBe('#c2410c')
    expect(style['--rs-accent-rgb']).toBe('194, 65, 12')
    expect(attrs['data-rs-custom']).toBe('')
    expect(attrs['data-rs-theme']).toBeUndefined()
  })

  it('leaves modern its own shadows and focus ring', () => {
    const { style } = run({ restarters_site_theme: site() })

    expect(style['--rs-accent']).toBe('#c2410c')
    expect(style['--rs-shadow-focus']).toBeUndefined()
  })

  it('does not mark the page custom for a site with only a preset', () => {
    const { attrs, style } = run({ restarters_site_theme: JSON.stringify({ theme: { preset: 'modern' }, properties: {} }) })

    expect(attrs).toEqual({ 'data-rs-theme': 'modern' })
    expect(style).toEqual({})
  })

  describe('malformed values leave the page classic', () => {
    it.each([
      ['not JSON', '{nope'],
      ['JSON null', 'null'],
      ['a number', '12'],
      ['a string', '"modern"'],
      ['an array', '[]'],
      ['properties that is a string', JSON.stringify({ theme: {}, properties: 'x' })],
    ])('%s', (_name, value) => {
      expect(run({ restarters_site_theme: value })).toEqual({ attrs: {}, style: {} })
    })

    it('applies none of the colours when one value is bad', () => {
      const { attrs, style } = run({
        restarters_site_theme: JSON.stringify({ theme: {}, properties: { '--rs-accent': '#c2410c', '--rs-link': { evil: true } } }),
      })

      expect(style).toEqual({})
      expect(attrs).toEqual({})
    })

    it('ignores properties that are not ours', () => {
      const { style } = run({ restarters_site_theme: JSON.stringify({ theme: {}, properties: { color: 'red', '--rs-accent': '#c2410c' } }) })

      expect(style).toEqual({ '--rs-accent': '#c2410c' })
    })

    it('ignores an unknown choice', () => {
      expect(run({ restarters_theme: 'neon' }).attrs).toEqual({})
    })

    it('still honours a good choice when the saved site is garbage', () => {
      expect(run({ restarters_theme: 'modern', restarters_site_theme: '{nope' }).attrs).toEqual({ 'data-rs-theme': 'modern' })
    })

    it('does not throw when localStorage itself throws', () => {
      const document = { documentElement: { style: { setProperty() {} }, setAttribute() {} } }
      const localStorage = { getItem() { throw new Error('denied') } }

      expect(() => new Function('document', 'localStorage', themeBootScript)(document, localStorage)).not.toThrow()
    })
  })

  describe('only colours the colour maths produces reach <html>', () => {
    const withProps = (properties) => run({ restarters_site_theme: JSON.stringify({ theme: { preset: 'classic' }, properties }) })

    it.each([
      ['a url', { '--rs-accent': 'url(http://evil/x)' }],
      ['a declaration smuggled in', { '--rs-accent': 'red;color:blue' }],
      ['a colour name', { '--rs-accent': 'red' }],
      ['an unknown --rs- name', { '--rs-anything': '#c2410c' }],
      ['a shadow of another shape', { '--rs-shadow-focus': 'url(http://evil/x)' }],
      ['a bad value beside good ones', { '--rs-accent': '#c2410c', '--rs-link': 'url(x)' }],
    ])('applies nothing for %s', (_, properties) => {
      expect(withProps(properties)).toEqual({ attrs: {}, style: {} })
    })

    it('accepts every property the colour maths can produce', () => {
      const properties = deriveTheme({ accent: '#c2410c', highlight: '#2255aa' }, SURFACES.classic)
      const { style, attrs } = withProps(properties)

      expect(style).toEqual(properties)
      expect(attrs['data-rs-custom']).toBe('')
    })
  })
})
