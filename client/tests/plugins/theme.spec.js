import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSessionStore } from '../../app/stores/session.js'
import { useThemeStore } from '../../app/stores/theme.js'

// plugins/theme.client.ts keeps <html> in step with the theme store.
const root = document.documentElement

function rsProperties() {
  return Array.from(root.style).filter((name) => name.startsWith('--rs-'))
}

async function runPlugin() {
  const mod = await import('../../app/plugins/theme.client.ts')
  mod.default()
  await nextTick()
}

describe('plugins/theme.client', () => {
  beforeEach(() => {
    localStorage.clear()
    root.removeAttribute('data-rs-theme')
    root.removeAttribute('data-rs-custom')
    root.removeAttribute('style')
    setActivePinia(createPinia())
    vi.stubGlobal('defineNuxtPlugin', (fn) => fn)
  })

  it('with nothing chosen and no site theme leaves <html> bare', async () => {
    await runPlugin()

    expect(root.hasAttribute('data-rs-theme')).toBe(false)
    expect(root.hasAttribute('data-rs-custom')).toBe(false)
    expect(rsProperties()).toEqual([])
    expect(root.getAttribute('style')).toBeFalsy()
  })

  it('sets data-rs-theme="modern" for the modern look and removes it for classic', async () => {
    const theme = useThemeStore()
    await runPlugin()

    theme.setChoice('modern')
    await nextTick()
    expect(root.getAttribute('data-rs-theme')).toBe('modern')

    theme.setChoice('classic')
    await nextTick()
    expect(root.hasAttribute('data-rs-theme')).toBe(false)
  })

  it('follows the site until the person chooses', async () => {
    const session = useSessionStore()
    const theme = useThemeStore()
    await runPlugin()

    session.site = { shortname: 'rt', theme: { preset: 'modern' } }
    session.loaded = true
    await nextTick()
    expect(root.getAttribute('data-rs-theme')).toBe('modern')

    theme.setChoice('classic')
    await nextTick()
    expect(root.hasAttribute('data-rs-theme')).toBe(false)

    theme.setChoice(null)
    await nextTick()
    expect(root.getAttribute('data-rs-theme')).toBe('modern')
  })

  it('sets the derived properties and data-rs-custom for custom colours, and removes them all again', async () => {
    const session = useSessionStore()
    await runPlugin()

    session.site = { shortname: 'rt', theme: { accent: '#c2410c', highlight: '#ffd1dc' } }
    session.loaded = true
    await nextTick()

    expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')
    expect(root.style.getPropertyValue('--rs-highlight')).toBe('#ffd1dc')
    expect(root.style.getPropertyValue('--rs-link')).toMatch(/^#[0-9a-f]{6}$/)
    expect(root.hasAttribute('data-rs-custom')).toBe(true)

    session.site = { shortname: 'restarters', theme: null }
    await nextTick()

    expect(rsProperties()).toEqual([])
    expect(root.hasAttribute('data-rs-custom')).toBe(false)
  })

  it('drops a property the new colours no longer derive', async () => {
    const theme = useThemeStore()
    await runPlugin()

    theme.setSite({ theme: { accent: '#c2410c', highlight: '#ffd1dc' } })
    await nextTick()
    expect(root.style.getPropertyValue('--rs-highlight')).toBe('#ffd1dc')

    theme.setSite({ theme: { accent: '#c2410c' } })
    await nextTick()
    expect(root.style.getPropertyValue('--rs-highlight')).toBe('')
    expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')
  })

  it('leaves properties of other kinds alone', async () => {
    root.style.setProperty('--bs-something', '1')
    root.style.setProperty('color', 'red')
    const theme = useThemeStore()
    await runPlugin()

    theme.setSite({ theme: { accent: '#c2410c' } })
    await nextTick()
    theme.setSite(null)
    await nextTick()

    expect(root.style.getPropertyValue('--bs-something')).toBe('1')
    expect(root.style.color).toBe('red')
  })

  it('adopts what the first-paint script applied, and removes it when the site has none', async () => {
    localStorage.setItem('restarters_site_theme', JSON.stringify({ theme: { accent: '#c2410c' }, properties: { '--rs-accent': '#c2410c' } }))
    root.style.setProperty('--rs-accent', '#c2410c')
    root.style.setProperty('--rs-leftover', 'x')
    root.setAttribute('data-rs-custom', '')
    setActivePinia(createPinia())

    const session = useSessionStore()
    await runPlugin()
    expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')
    expect(root.style.getPropertyValue('--rs-leftover')).toBe('')

    // The session says this site has no theme after all.
    session.site = { shortname: 'restarters', theme: null }
    session.loaded = true
    await nextTick()

    expect(rsProperties()).toEqual([])
    expect(root.hasAttribute('data-rs-custom')).toBe(false)
  })

  it('drops the site look, and its saved copy, when the site goes (signing out in the app)', async () => {
    const session = useSessionStore()
    await runPlugin()
    session.site = { shortname: 'rt', theme: { preset: 'modern', accent: '#c2410c' }, logo: 'https://example.test/logo.png' }
    session.loaded = true
    await nextTick()
    expect(root.getAttribute('data-rs-theme')).toBe('modern')
    expect(localStorage.getItem('restarters_site_theme')).not.toBeNull()

    session.site = null
    await nextTick()

    expect(root.hasAttribute('data-rs-theme')).toBe(false)
    expect(root.hasAttribute('data-rs-custom')).toBe(false)
    expect(rsProperties()).toEqual([])
    expect(localStorage.getItem('restarters_site_theme')).toBeNull()
    expect(useThemeStore().siteLogo).toBeNull()
  })

  it('keeps the saved site theme when the session has not loaded', async () => {
    localStorage.setItem('restarters_site_theme', JSON.stringify({ theme: { preset: 'modern' }, properties: {} }))
    setActivePinia(createPinia())

    await runPlugin()

    expect(root.getAttribute('data-rs-theme')).toBe('modern')
    expect(localStorage.getItem('restarters_site_theme')).not.toBeNull()
  })
})
