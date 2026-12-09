import { describe, expect, it } from 'vitest'
import { effectiveTheme } from '../../app/utils/effectiveTheme.js'

const site = (theme, logo = null) => ({ theme, logo })

describe('utils/effectiveTheme', () => {
  describe('look: choice, then the site, then classic', () => {
    it.each([
      ['nothing at all', {}, 'classic'],
      ['no site theme', { site: site(null) }, 'classic'],
      ['site preset modern', { site: site({ preset: 'modern' }) }, 'modern'],
      ['site preset classic', { site: site({ preset: 'classic' }) }, 'classic'],
      ['choice modern over site classic', { choice: 'modern', site: site({ preset: 'classic' }) }, 'modern'],
      ['choice classic over site modern', { choice: 'classic', site: site({ preset: 'modern' }) }, 'classic'],
      ['choice modern, no site', { choice: 'modern' }, 'modern'],
      ['an unknown choice is ignored', { choice: 'neon', site: site({ preset: 'modern' }) }, 'modern'],
      ['an unknown preset is ignored', { site: site({ preset: 'neon' }) }, 'classic'],
      ['a group never changes the look', { group: { accent: '#c2410c' } }, 'classic'],
    ])('%s', (_name, input, look) => {
      expect(effectiveTheme(input).look).toBe(look)
    })
  })

  describe('colours: the group over the site over none', () => {
    it.each([
      ['none', {}, null, null],
      ['the site accent', { site: site({ accent: '#c2410c' }) }, { accent: '#c2410c' }, 'site'],
      ['the site accent and highlight', { site: site({ accent: '#c2410c', highlight: '#ffd1dc' }) }, { accent: '#c2410c', highlight: '#ffd1dc' }, 'site'],
      ['the group alone', { group: { accent: '#7c3aed' } }, { accent: '#7c3aed' }, 'group'],
      ['the group over the site', { site: site({ accent: '#c2410c' }), group: { accent: '#7c3aed' } }, { accent: '#7c3aed' }, 'group'],
      [
        'a group with only an accent keeps the site highlight',
        { site: site({ accent: '#c2410c', highlight: '#ffd1dc' }), group: { accent: '#7c3aed' } },
        { accent: '#7c3aed', highlight: '#ffd1dc' },
        'group',
      ],
      [
        'a group with only a highlight keeps the site accent',
        { site: site({ accent: '#c2410c' }), group: { highlight: '#ffd1dc' } },
        { accent: '#c2410c', highlight: '#ffd1dc' },
        'group',
      ],
      [
        'groups switched off: the site wins',
        { site: site({ accent: '#c2410c', groups: false }), group: { accent: '#7c3aed' } },
        { accent: '#c2410c' },
        'site',
      ],
      [
        'groups switched off and no site colours: none',
        { site: site({ groups: false }), group: { accent: '#7c3aed' } },
        null,
        null,
      ],
      [
        'groups true is the same as unset',
        { site: site({ accent: '#c2410c', groups: true }), group: { accent: '#7c3aed' } },
        { accent: '#7c3aed' },
        'group',
      ],
      ['a null group theme', { site: site({ accent: '#c2410c' }), group: null }, { accent: '#c2410c' }, 'site'],
      ['upper case is stored lower case', { group: { accent: '#C2410C' } }, { accent: '#c2410c' }, 'group'],
    ])('%s', (_name, input, colours, source) => {
      const result = effectiveTheme(input)

      expect(result.colours).toEqual(colours)
      expect(result.source).toBe(source)
    })

    it('the choice of look does not touch the colours', () => {
      expect(effectiveTheme({ choice: 'modern', site: site({ accent: '#c2410c' }) }).colours).toEqual({ accent: '#c2410c' })
    })
  })

  describe('invalid or unacceptable colours are dropped', () => {
    it.each([
      ['too pale an accent', { site: site({ accent: '#fefefe' }) }, null],
      ['not a colour', { site: site({ accent: 'teal' }) }, null],
      ['a highlight that is white', { site: site({ highlight: '#ffffff' }) }, null],
      ['a bad accent beside a good highlight', { site: site({ accent: '#ffff00', highlight: '#ffd1dc' }) }, { highlight: '#ffd1dc' }],
      ['a bad group accent falls back to the site accent', { site: site({ accent: '#c2410c' }), group: { accent: '#ffff00' } }, { accent: '#c2410c' }],
    ])('%s', (_name, input, colours) => {
      expect(effectiveTheme(input).colours).toEqual(colours)
    })

    it('says no source when everything was dropped', () => {
      expect(effectiveTheme({ site: site({ accent: '#fefefe' }) }).source).toBeNull()
    })
  })

  describe('logo', () => {
    it.each([
      [{ site: site(null, 'https://x.test/logo.png') }, 'https://x.test/logo.png'],
      [{ site: site(null, null) }, null],
      [{ site: site(null, '') }, null],
      [{}, null],
    ])('%j', (input, logo) => {
      expect(effectiveTheme(input).logo).toBe(logo)
    })
  })
})
