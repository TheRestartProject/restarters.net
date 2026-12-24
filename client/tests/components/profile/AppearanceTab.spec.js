import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it } from 'vitest'
import AppearanceTab from '../../../app/components/profile/AppearanceTab.vue'
import { useThemeStore } from '../../../app/stores/theme.js'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

function mountComponent() {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })

  return mount(AppearanceTab, { global: { plugins: [i18n] } })
}

const radio = (wrapper, id) => wrapper.find(`[data-testid="appearance-option-${id}"]`)

describe('components/profile/AppearanceTab', () => {
  let theme

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    theme = useThemeStore()
  })

  it('offers the site\'s look, Classic and Modern as a radio group, with the site\'s look selected by default', () => {
    const wrapper = mountComponent()

    expect(wrapper.find('[role="radiogroup"]').exists()).toBe(true)
    expect(wrapper.findAll('input[type="radio"]')).toHaveLength(3)
    expect(wrapper.text()).toContain('Use this site\'s look')
    expect(wrapper.text()).toContain('Classic')
    expect(wrapper.text()).toContain('Modern')
    expect(radio(wrapper, 'site').element.checked).toBe(true)
    expect(radio(wrapper, 'classic').element.checked).toBe(false)
    expect(radio(wrapper, 'modern').element.checked).toBe(false)
  })

  it('gives each choice a short description', () => {
    const wrapper = mountComponent()

    for (const key of ['site', 'classic', 'modern']) {
      expect(wrapper.text()).toContain(clientEn.client.theme.appearance[`${key}_description`])
    }
  })

  // The profile's panels make every label bold and the site's check rows let a
  // long label drop under its box; on a phone that put each radio on a line
  // of its own above three lines of bold text.
  it('lays each choice out as a radio beside its text: bold name, description in normal weight', () => {
    const wrapper = mountComponent()
    const options = wrapper.findAll('.appearance-option')

    expect(options).toHaveLength(3)
    for (const option of options) {
      expect(option.find('label strong').exists()).toBe(true)
      expect(option.find('label span').classes()).toContain('fw-normal')
      // The radio, its label and the sample are the option's direct children,
      // which is what the grid in the stylesheet places.
      expect(Array.from(option.element.children).map((child) => child.tagName)).toEqual(['INPUT', 'LABEL', 'DIV'])
    }

    const source = readFileSync(join(process.cwd(), 'app/components/profile/AppearanceTab.vue'), 'utf8')
    expect(source).toMatch(/\.appearance-option\s*\{[^}]*display:\s*grid/)
  })

  it('says the choice is for this device', () => {
    expect(mountComponent().get('[data-testid="appearance-device-note"]').text()).toMatch(/this device/i)
  })

  it('has no save button', () => {
    expect(mountComponent().find('button').exists()).toBe(false)
  })

  it('applies Modern at once and remembers it on this device', async () => {
    const wrapper = mountComponent()

    await radio(wrapper, 'modern').setValue(true)

    expect(theme.choice).toBe('modern')
    expect(theme.look).toBe('modern')
    expect(localStorage.getItem('restarters_theme')).toBe('modern')
    expect(radio(wrapper, 'modern').element.checked).toBe(true)
  })

  it('applies Classic at once, even on a site that starts in modern', async () => {
    theme.setSite({ theme: { preset: 'modern' } })
    const wrapper = mountComponent()

    await radio(wrapper, 'classic').setValue(true)

    expect(theme.look).toBe('classic')
    expect(localStorage.getItem('restarters_theme')).toBe('classic')
  })

  it('goes back to the site\'s look by removing the stored choice', async () => {
    theme.setSite({ theme: { preset: 'modern' } })
    theme.setChoice('classic')
    const wrapper = mountComponent()

    expect(radio(wrapper, 'classic').element.checked).toBe(true)

    await radio(wrapper, 'site').setValue(true)

    expect(theme.choice).toBeNull()
    expect(theme.look).toBe('modern')
    expect(localStorage.getItem('restarters_theme')).toBeNull()
  })

  it('shows what was chosen on an earlier visit', () => {
    localStorage.setItem('restarters_theme', 'modern')
    setActivePinia(createPinia())

    expect(radio(mountComponent(), 'modern').element.checked).toBe(true)
  })

  describe('samples', () => {
    it('draws a button and a line of text in each look, whatever the page is in now', () => {
      theme.setChoice('modern')
      const wrapper = mountComponent()

      const classic = wrapper.get('[data-testid="appearance-sample-classic"]')
      const modern = wrapper.get('[data-testid="appearance-sample-modern"]')

      expect(classic.attributes('data-sample-look')).toBe('classic')
      expect(modern.attributes('data-sample-look')).toBe('modern')

      for (const sample of [classic, modern]) {
        expect(sample.attributes('aria-hidden')).toBe('true')
        expect(sample.text()).toContain('Button')
        expect(sample.text()).toContain('A line of text')
      }

      // Own styles, not the page's tokens.
      const classicButton = classic.get('.appearance-sample__button').element.style
      const modernButton = modern.get('.appearance-sample__button').element.style

      expect(classicButton.textTransform).toBe('uppercase')
      expect(classicButton.boxShadow).not.toBe('none')
      expect(modernButton.textTransform).toBe('none')
      expect(modernButton.borderRadius).toBe('8px')
      expect(classic.attributes('style') + modern.attributes('style')).not.toContain('var(')
    })

    it('draws the site\'s sample in the look the site starts in', () => {
      theme.setSite({ theme: { preset: 'modern' } })

      expect(mountComponent().get('[data-testid="appearance-sample-site"]').attributes('data-sample-look')).toBe('modern')
    })

    it('draws the site\'s sample classic when the site has no theme', () => {
      expect(mountComponent().get('[data-testid="appearance-sample-site"]').attributes('data-sample-look')).toBe('classic')
    })
  })
})
