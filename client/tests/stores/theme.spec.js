import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useThemeStore } from '../../app/stores/theme.js'

const SITE = (theme, logo = null) => ({ network_id: 2, shortname: 'rt', name: 'RT', theme, logo })

describe('stores/theme', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('starts classic with nothing chosen and no site theme', () => {
    const store = useThemeStore()

    expect(store.look).toBe('classic')
    expect(store.colours).toBeNull()
    expect(store.customProperties).toEqual({})
    expect(store.hasCustomColours).toBe(false)
    expect(localStorage.length).toBe(0)
  })

  describe('choice', () => {
    it('is kept in localStorage only when explicitly chosen', () => {
      const store = useThemeStore()

      store.setChoice('modern')
      expect(store.choice).toBe('modern')
      expect(store.look).toBe('modern')
      expect(localStorage.getItem('restarters_theme')).toBe('modern')

      store.setChoice('classic')
      expect(localStorage.getItem('restarters_theme')).toBe('classic')
    })

    it('removes the key when set back to null', () => {
      const store = useThemeStore()

      store.setChoice('modern')
      store.setChoice(null)

      expect(store.choice).toBeNull()
      expect(localStorage.getItem('restarters_theme')).toBeNull()
    })

    it('ignores a value that is not a look', () => {
      const store = useThemeStore()

      store.setChoice('neon')

      expect(store.choice).toBeNull()
      expect(localStorage.getItem('restarters_theme')).toBeNull()
    })

    it('is read back on the next visit', () => {
      localStorage.setItem('restarters_theme', 'modern')

      expect(useThemeStore().choice).toBe('modern')
    })

    it('ignores a stored value that is not a look', () => {
      localStorage.setItem('restarters_theme', 'neon')

      expect(useThemeStore().choice).toBeNull()
    })

    it('does not use cookies', () => {
      useThemeStore().setChoice('modern')

      expect(document.cookie).not.toContain('restarters_theme')
    })
  })

  describe('site theme', () => {
    it('sets the look from the preset and the colours from the site', () => {
      const store = useThemeStore()

      store.setSite(SITE({ preset: 'modern', accent: '#c2410c', highlight: null, groups: true }))

      expect(store.look).toBe('modern')
      expect(store.colours).toEqual({ accent: '#c2410c' })
      expect(store.customProperties['--rs-accent']).toBe('#c2410c')
      expect(store.hasCustomColours).toBe(true)
    })

    it('lets the person\'s choice beat the preset', () => {
      const store = useThemeStore()

      store.setSite(SITE({ preset: 'modern' }))
      store.setChoice('classic')

      expect(store.look).toBe('classic')
    })

    it('mirrors the theme and its derived properties to localStorage', () => {
      const store = useThemeStore()

      store.setSite(SITE({ preset: 'classic', accent: '#c2410c' }, 'https://x.test/l.png'))

      const saved = JSON.parse(localStorage.getItem('restarters_site_theme'))

      expect(saved.theme).toEqual({ preset: 'classic', accent: '#c2410c' })
      expect(saved.logo).toBe('https://x.test/l.png')
      expect(saved.properties['--rs-accent']).toBe('#c2410c')
      expect(saved.properties['--rs-link']).toMatch(/^#[0-9a-f]{6}$/)
    })

    it('saves no group colours, ever', () => {
      const store = useThemeStore()

      store.setSite(SITE({ preset: 'classic', accent: '#c2410c' }))
      store.setGroup({ accent: '#7c3aed' })
      store.setSite(SITE({ preset: 'classic', accent: '#c2410c' }))

      expect(localStorage.getItem('restarters_site_theme')).not.toContain('7c3aed')
    })

    it.each([[null], [SITE(null)], [undefined]])('removes the saved theme when the site has none (%j)', (site) => {
      const store = useThemeStore()

      store.setSite(SITE({ preset: 'modern' }))
      expect(localStorage.getItem('restarters_site_theme')).not.toBeNull()

      store.setSite(site)

      expect(localStorage.getItem('restarters_site_theme')).toBeNull()
      expect(store.siteTheme).toBeNull()
      expect(store.look).toBe('classic')
    })

    it('starts from what the last visit saved, so it agrees with the first-paint script', () => {
      localStorage.setItem('restarters_site_theme', JSON.stringify({ theme: { preset: 'modern', accent: '#c2410c' }, properties: {} }))

      const store = useThemeStore()

      expect(store.look).toBe('modern')
      expect(store.colours).toEqual({ accent: '#c2410c' })
    })

    it.each(['{nope', 'null', '12', JSON.stringify({ theme: 'x' })])('starts classic from a malformed saved value (%s)', (value) => {
      localStorage.setItem('restarters_site_theme', value)

      expect(useThemeStore().look).toBe('classic')
    })

    it('derives properties for the look that applies', () => {
      const store = useThemeStore()

      store.setSite(SITE({ preset: 'classic', accent: '#c2410c' }))
      expect(store.customProperties).toHaveProperty('--rs-shadow-box-accent')

      store.setChoice('modern')
      expect(store.customProperties).not.toHaveProperty('--rs-shadow-box-accent')
    })

    it('exposes the site logo', () => {
      const store = useThemeStore()

      store.setSite(SITE(null, 'https://x.test/l.png'))

      expect(store.logo).toBe('https://x.test/l.png')
    })
  })

  describe('group theme', () => {
    it('applies over the site colours and is never persisted', () => {
      const store = useThemeStore()

      store.setSite(SITE({ accent: '#c2410c', highlight: '#ffd1dc' }))
      store.setGroup({ accent: '#7c3aed' })

      expect(store.colours).toEqual({ accent: '#7c3aed', highlight: '#ffd1dc' })
      expect(localStorage.getItem('restarters_site_theme')).toContain('c2410c')
      expect(Object.keys(localStorage).join()).not.toMatch(/group/)

      store.setGroup(null)
      expect(store.colours).toEqual({ accent: '#c2410c', highlight: '#ffd1dc' })
    })

    it('is dropped when the site has switched groups off', () => {
      const store = useThemeStore()

      store.setSite(SITE({ accent: '#c2410c', groups: false }))
      store.setGroup({ accent: '#7c3aed' })

      expect(store.colours).toEqual({ accent: '#c2410c' })
    })

    it('is cleared by its owner but not by a page that has been replaced', () => {
      const store = useThemeStore()

      store.setGroup({ accent: '#7c3aed' }, 1)
      store.setGroup({ accent: '#c2410c' }, 2)
      store.clearGroup(1)

      expect(store.colours).toEqual({ accent: '#c2410c' })

      store.clearGroup(2)
      expect(store.colours).toBeNull()
    })
  })
})
