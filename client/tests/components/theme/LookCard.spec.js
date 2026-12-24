import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LookCard from '../../../app/components/theme/LookCard.vue'
import { useGroupsStore } from '../../../app/stores/groups.js'
import { useNetworksStore } from '../../../app/stores/networks.js'
import fixture from '../../fixtures/theme-colours.json'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

const STUBS = {
  BAlert: { template: '<div role="alert" v-bind="$attrs"><slot /></div>' },
  BButton: { template: '<button v-bind="$attrs"><slot /></button>' },
}

// Rows of the colour fixture the server's tests use too.
const paleAccent = fixture.colours.find((c) => !c.accentOk && c.hex !== '#ffffff' && c.hex !== '#fefefe' && c.hex !== '#ffff00' && c.highlightOk)
const nearWhite = fixture.colours.find((c) => c.hex === '#fefefe')
const goodAccent = fixture.colours.find((c) => c.hex === '#c2410c')
const goodHighlight = fixture.colours.find((c) => c.hex === '#ffd1dc')

function mountCard(props) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })

  return mount(LookCard, { props, global: { plugins: [i18n], stubs: STUBS } })
}

const group = (extra = {}) => ({ kind: 'group', id: 5, theme: null, ...extra })
const network = (extra = {}) => ({ kind: 'network', id: 1, theme: null, hasLogo: false, ...extra })

const text = (wrapper, field) => wrapper.get(`[data-testid="look-${wrapper.props('kind')}-${field}-text"]`)
const picker = (wrapper, field) => wrapper.get(`[data-testid="look-${wrapper.props('kind')}-${field}-picker"]`)
const clear = (wrapper, field) => wrapper.get(`[data-testid="look-${wrapper.props('kind')}-${field}-clear"]`)
const save = (wrapper) => wrapper.get(`[data-testid="look-${wrapper.props('kind')}-save"]`)

describe('components/theme/LookCard', () => {
  let groups
  let networks

  beforeEach(() => {
    setActivePinia(createPinia())
    groups = useGroupsStore()
    networks = useNetworksStore()
    groups.updateTheme = vi.fn().mockResolvedValue({ theme: null })
    networks.updateTheme = vi.fn().mockResolvedValue({ theme: null })
  })

  it('has two colour fields, each a picker and a hex field with their own labels', () => {
    const wrapper = mountCard(group())

    expect(wrapper.text()).toContain('Main colour')
    expect(wrapper.text()).toContain('Highlight colour')
    expect(wrapper.findAll('input[type="color"]')).toHaveLength(2)
    expect(wrapper.get('label[for="look-group-accent-text"]').text()).toBe('Main colour')
    expect(picker(wrapper, 'accent').attributes('aria-label')).toBe('Main colour, colour picker')
    expect(wrapper.get('[data-testid="look-sample"]').exists()).toBe(true)
  })

  it('shows the saved colours', () => {
    const wrapper = mountCard(group({ theme: { accent: '#c2410c', highlight: '#ffd1dc' } }))

    expect(text(wrapper, 'accent').element.value).toBe('#c2410c')
    expect(picker(wrapper, 'accent').element.value).toBe('#c2410c')
    expect(text(wrapper, 'highlight').element.value).toBe('#ffd1dc')
  })

  it('moves the picker when a valid hex is typed, and the text when a colour is picked', async () => {
    const wrapper = mountCard(group())

    await text(wrapper, 'accent').setValue('#C2410C')
    expect(picker(wrapper, 'accent').element.value).toBe('#c2410c')

    await picker(wrapper, 'highlight').setValue('#ffd1dc')
    expect(text(wrapper, 'highlight').element.value).toBe('#ffd1dc')
  })

  it('forgives a missing # and the short form', async () => {
    const wrapper = mountCard(group())

    await text(wrapper, 'accent').setValue('c2410c')
    expect(picker(wrapper, 'accent').element.value).toBe('#c2410c')

    await text(wrapper, 'accent').setValue('#c40')
    await save(wrapper).trigger('click')
    await wrapper.get('form').trigger('submit')
    expect(groups.updateTheme).toHaveBeenCalledWith(5, { accent: '#cc4400', highlight: null })
  })

  it('keeps an unsaved edit when the host hands back an equal theme', async () => {
    const wrapper = mountCard(network({ theme: { accent: '#c2410c', preset: 'classic' }, hasLogo: false }))

    await text(wrapper, 'accent').setValue('#7c3aed')
    await wrapper.setProps({ theme: { accent: '#c2410c', preset: 'classic' } })
    expect(text(wrapper, 'accent').element.value).toBe('#7c3aed')

    // A logo upload flips hasLogo; the saved theme is the same, so the draft stays.
    await wrapper.setProps({ hasLogo: true })
    expect(text(wrapper, 'accent').element.value).toBe('#7c3aed')

    // A genuinely different saved theme still replaces the fields.
    await wrapper.setProps({ theme: { accent: '#0f766e' } })
    expect(text(wrapper, 'accent').element.value).toBe('#0f766e')
  })

  it('resets when the saved logo choice stops applying because the logo went', async () => {
    const wrapper = mountCard(network({ theme: { logo: true }, hasLogo: true }))

    expect(wrapper.get('input[type="checkbox"]').element.checked).toBe(true)
    await wrapper.setProps({ hasLogo: false })
    expect(wrapper.get('input[type="checkbox"]').element.checked).toBe(false)
  })

  it('accepts a pasted value with spaces: the hex field has no maxlength', () => {
    const wrapper = mountCard(group())

    expect(text(wrapper, 'accent').attributes('maxlength')).toBeUndefined()
  })

  it('waits for the field to be left before judging a three-digit prefix', async () => {
    const wrapper = mountCard(group())

    await text(wrapper, 'accent').setValue('#ee4')
    expect(wrapper.find('[data-testid="look-group-accent-error"]').exists()).toBe(false)
    expect(picker(wrapper, 'accent').element.value).toBe('#0394a6')

    await text(wrapper, 'accent').setValue('#ee4411')
    expect(wrapper.find('[data-testid="look-group-accent-error"]').exists()).toBe(false)

    await text(wrapper, 'accent').setValue('#ee4')
    await text(wrapper, 'accent').trigger('blur')
    expect(wrapper.get('[data-testid="look-group-accent-error"]').text()).toContain('too pale')
  })

  it('"Use the Restarters colour" empties the field and the picker goes back to the default', async () => {
    const wrapper = mountCard(group({ theme: { accent: '#c2410c' } }))

    expect(clear(wrapper, 'accent').text()).toBe('Use the Restarters colour')
    await clear(wrapper, 'accent').trigger('click')

    expect(text(wrapper, 'accent').element.value).toBe('')
    expect(picker(wrapper, 'accent').element.value).toBe('#0394a6')
    expect(clear(wrapper, 'accent').element.disabled).toBe(true)
  })

  it('has no network-only controls on a group', () => {
    const wrapper = mountCard(group())

    expect(wrapper.find('[data-testid="look-preset"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="look-logo"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="look-groups"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="look-network-help"]').exists()).toBe(false)
  })

  describe('network', () => {
    it('offers the starting look, the logo and groups\' colours', () => {
      const wrapper = mountCard(network({ theme: { preset: 'modern', groups: false } }))

      expect(wrapper.get('[data-testid="look-preset-classic"]').element.checked).toBe(false)
      expect(wrapper.get('[data-testid="look-preset-modern"]').element.checked).toBe(true)
      expect(wrapper.text()).toContain('until they choose their own in Profile & preferences')
      expect(wrapper.text()).toContain('Show our logo instead of the Restarters name')
      expect(wrapper.get('[data-testid="look-groups"]').element.checked).toBe(false)
      expect(wrapper.text()).toContain('Let groups use their own colours')
      expect(wrapper.get('[data-testid="look-network-help"]').text()).toContain('the next time they open the site or app')
    })

    it('starts Classic with groups\' colours allowed', () => {
      const wrapper = mountCard(network())

      expect(wrapper.get('[data-testid="look-preset-classic"]').element.checked).toBe(true)
      expect(wrapper.get('[data-testid="look-groups"]').element.checked).toBe(true)
    })

    it('disables the logo choice, with a hint, while no logo is uploaded', () => {
      const wrapper = mountCard(network({ hasLogo: false }))
      const logo = wrapper.get('[data-testid="look-logo"]')

      expect(logo.element.disabled).toBe(true)
      expect(wrapper.get('[data-testid="look-logo-hint"]').text()).toContain('Upload a logo')
      expect(logo.attributes('aria-describedby')).toBe(wrapper.get('[data-testid="look-logo-hint"]').attributes('id'))
    })

    it('enables the logo choice once a logo is uploaded', async () => {
      const wrapper = mountCard(network({ hasLogo: true, theme: { logo: true } }))
      const logo = wrapper.get('[data-testid="look-logo"]')

      expect(logo.element.disabled).toBe(false)
      expect(logo.element.checked).toBe(true)
      expect(wrapper.find('[data-testid="look-logo-hint"]').exists()).toBe(false)
    })

    it('saves all five settings through the networks store', async () => {
      networks.updateTheme.mockResolvedValue({ theme: {} })
      const wrapper = mountCard(network({ hasLogo: true }))

      await text(wrapper, 'accent').setValue('#c2410c')
      await wrapper.get('[data-testid="look-preset-modern"]').setValue(true)
      await wrapper.get('[data-testid="look-logo"]').setValue(true)
      await wrapper.get('[data-testid="look-groups"]').setValue(false)
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(networks.updateTheme).toHaveBeenCalledWith(1, {
        accent: '#c2410c',
        highlight: null,
        preset: 'modern',
        logo: true,
        groups: false,
      })
      expect(groups.updateTheme).not.toHaveBeenCalled()
    })
  })

  describe('validation', () => {
    it('says so before saving when the main colour is too pale to see on a white page', async () => {
      expect(paleAccent).toBeTruthy()
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue(paleAccent.hex)

      const error = wrapper.get('[data-testid="look-group-accent-error"]')
      expect(error.text()).toBe('That colour is too pale to see on a white page.')
      expect(error.attributes('role')).toBe('alert')
      expect(text(wrapper, 'accent').attributes('aria-invalid')).toBe('true')
      expect(text(wrapper, 'accent').attributes('aria-describedby')).toContain(error.attributes('id'))
    })

    it('says so for a near-white highlight', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'highlight').setValue(nearWhite.hex)

      expect(wrapper.get('[data-testid="look-group-highlight-error"]').text()).toBe('That colour is too pale to see on a white page.')
    })

    it('agrees with the shared fixture on every well-formed colour', async () => {
      const wrapper = mountCard(group())

      // The card also forgives a missing # and the short form, which the server
      // would refuse as typed; it sends the six-digit form, so only strictly
      // well-formed rows are compared here.
      for (const { hex, accentOk, highlightOk } of fixture.colours.filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex ?? ''))) {
        await text(wrapper, 'accent').setValue(hex)
        await text(wrapper, 'highlight').setValue(hex)

        expect(wrapper.find('[data-testid="look-group-accent-error"]').exists(), `accent ${hex}`).toBe(!accentOk)
        expect(wrapper.find('[data-testid="look-group-highlight-error"]').exists(), `highlight ${hex}`).toBe(!highlightOk)
      }
    })

    it('does not nag about a half-typed value until the field is left, then asks for six digits', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#c24')
      // "#c24" is a whole short colour; a four-digit one is not.
      await text(wrapper, 'accent').setValue('#c241')
      expect(wrapper.find('[data-testid="look-group-accent-error"]').exists()).toBe(false)

      await text(wrapper, 'accent').trigger('blur')
      expect(wrapper.get('[data-testid="look-group-accent-error"]').text()).toContain('six hexadecimal digits')
    })

    it('saves nothing while a colour is refused', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue(paleAccent.hex)
      await wrapper.get('form').trigger('submit')

      expect(groups.updateTheme).not.toHaveBeenCalled()
    })
  })

  describe('sample', () => {
    const body = (wrapper, look) => wrapper.get(`[data-testid="look-sample-${look}"] [data-testid="look-sample-body"]`)
    const part = (wrapper, look, name) => wrapper.get(`[data-testid="look-sample-${look}"] [data-testid="look-sample-${name}"]`)

    it('shows a main button, a secondary button, a link, a tab and a highlighted panel in both looks', () => {
      const wrapper = mountCard(group())

      for (const look of ['classic', 'modern']) {
        for (const name of ['main', 'secondary', 'link', 'tab', 'panel']) {
          expect(part(wrapper, look, name).exists(), `${look} ${name}`).toBe(true)
        }
      }

      expect(wrapper.get('[data-testid="look-sample-modern"]').attributes('data-rs-theme')).toBe('modern')
      expect(wrapper.get('[data-testid="look-sample-classic"]').attributes('data-rs-theme')).toBeUndefined()
    })

    it('draws the colours being edited, in both looks, without waiting for a save', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue(goodAccent.hex)
      await text(wrapper, 'highlight').setValue(goodHighlight.hex)

      for (const look of ['classic', 'modern']) {
        expect(body(wrapper, look).element.style.getPropertyValue('--rs-accent')).toBe('#c2410c')
        expect(body(wrapper, look).element.style.getPropertyValue('--rs-highlight')).toBe('#ffd1dc')
        expect(part(wrapper, look, 'secondary').element.style.background).toBe('#ffd1dc')
        expect(part(wrapper, look, 'tab').element.style.borderBottom).toContain('#c2410c')
      }

      // Modern's main button is the accent; classic's stays white with an outline.
      expect(part(wrapper, 'modern', 'main').element.style.background).toBe('#c2410c')
      expect(part(wrapper, 'classic', 'main').element.style.background).toBe('#ffffff')
      expect(groups.updateTheme).not.toHaveBeenCalled()
    })

    it('uses the look\'s own colours while none are set, and does not touch the page', () => {
      const wrapper = mountCard(group())

      expect(body(wrapper, 'classic').element.style.getPropertyValue('--rs-accent')).toBe('')
      expect(part(wrapper, 'modern', 'main').element.style.background).toBe('#006f80')
      expect(document.documentElement.style.getPropertyValue('--rs-accent')).toBe('')
    })

    it('does not draw a colour that would be refused', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue(paleAccent.hex)

      expect(body(wrapper, 'modern').element.style.getPropertyValue('--rs-accent')).toBe('')
    })

    it('says in a plain sentence when text on a chosen colour is hard to read', async () => {
      const wrapper = mountCard(group())
      expect(wrapper.find('[data-testid="look-contrast"]').exists()).toBe(false)

      // Mid grey: neither white nor the ink reaches 4.5:1 on it.
      await text(wrapper, 'highlight').setValue('#808080')

      const warning = wrapper.get('[data-testid="look-contrast"]')
      expect(warning.text()).toMatch(/The text on the highlight colour has a contrast of \d+(\.\d)?:1, which is under the 4\.5:1/)
    })

    it('stays quiet for colours that read well', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#7c3aed')
      await text(wrapper, 'highlight').setValue('#ffbe5f')

      expect(wrapper.find('[data-testid="look-contrast"]').exists()).toBe(false)
    })
  })

  it('a network\'s choices are rows in which a long label wraps beside its box, not under it', () => {
    const wrapper = mountCard(network({ hasLogo: true }))
    const rows = wrapper.findAll('.form-check')

    expect(rows).toHaveLength(4)
    for (const row of rows) {
      expect(row.classes()).toEqual(expect.arrayContaining(['d-flex', 'align-items-start']))
      expect(row.find('input').classes()).toEqual(expect.arrayContaining(['flex-shrink-0', 'mt-1']))
    }
  })

  it('draws the ring of a box that is not picked in a colour that can be seen', () => {
    const source = readFileSync(join(process.cwd(), 'app/components/theme/LookCard.vue'), 'utf8')

    expect(source).toMatch(/\.look-card \.form-check-input:not\(:checked\):not\(:disabled\)\s*\{\s*border-color:\s*var\(--rs-muted\)/)
  })

  describe('saving', () => {
    it('saves a group\'s colours, null for an empty one, and says so', async () => {
      groups.updateTheme.mockResolvedValue({ theme: { accent: '#c2410c' } })
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#c2410c')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(groups.updateTheme).toHaveBeenCalledWith(5, { accent: '#c2410c', highlight: null })
      expect(wrapper.get('[data-testid="look-group-saved"]').text()).toBe('Look saved.')
      expect(wrapper.find('[data-testid="look-group-failed"]').exists()).toBe(false)
    })

    it('saves an emptied colour as null so the server removes it', async () => {
      const wrapper = mountCard(group({ theme: { accent: '#c2410c', highlight: '#ffd1dc' } }))

      await clear(wrapper, 'accent').trigger('click')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(groups.updateTheme).toHaveBeenCalledWith(5, { accent: null, highlight: '#ffd1dc' })
    })

    it('saves nothing when nothing has changed', async () => {
      const wrapper = mountCard(group({ theme: { accent: '#c2410c' } }))

      expect(save(wrapper).element.disabled).toBe(true)
      await wrapper.get('form').trigger('submit')

      expect(groups.updateTheme).not.toHaveBeenCalled()
    })

    it('treats a network with nothing set and the defaults as unchanged', async () => {
      const wrapper = mountCard(network())

      await wrapper.get('form').trigger('submit')

      expect(networks.updateTheme).not.toHaveBeenCalled()
    })

    it('clears the saved message when the values change again', async () => {
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#c2410c')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(wrapper.find('[data-testid="look-group-saved"]').exists()).toBe(true)

      await text(wrapper, 'accent').setValue('#7c3aed')
      expect(wrapper.find('[data-testid="look-group-saved"]').exists()).toBe(false)
    })

    it('shows the server\'s 422 message when it still refuses', async () => {
      groups.updateTheme.mockRejectedValue({
        status: 422,
        message: 'The given data was invalid.',
        data: { errors: { accent: ['That colour is too pale to see on a white page.'] } },
      })
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#c2410c')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      const failed = wrapper.get('[data-testid="look-group-failed"]')
      expect(failed.text()).toBe('That colour is too pale to see on a white page.')
      expect(wrapper.find('[data-testid="look-group-saved"]').exists()).toBe(false)
      // Still saveable once the person changes something.
      expect(save(wrapper).element.disabled).toBe(false)
    })

    it('with no signal says it needs the internet, not "try again"', async () => {
      groups.updateTheme.mockRejectedValueOnce({ status: null, offline: true, message: 'Failed to fetch' })
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#c2410c')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(wrapper.get('[data-testid="look-group-failed"]').text()).toBe('No connection. This needs the internet.')
      expect(wrapper.find('[data-testid="look-group-saved"]').exists()).toBe(false)
      // Nothing was saved, so it can be saved again once there is signal.
      expect(save(wrapper).element.disabled).toBe(false)
    })

    it('shows the message of a 422 that carries no field errors, and a general one for other failures', async () => {
      groups.updateTheme.mockRejectedValueOnce({ status: 422, message: 'Upload a logo first.' })
      const wrapper = mountCard(group())

      await text(wrapper, 'accent').setValue('#c2410c')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(wrapper.get('[data-testid="look-group-failed"]').text()).toBe('Upload a logo first.')

      groups.updateTheme.mockRejectedValueOnce({ status: 500, message: 'Server Error' })
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(wrapper.get('[data-testid="look-group-failed"]').text()).toBe('The look could not be saved. Please try again.')
    })

    it('follows the stored theme when it changes under it', async () => {
      const wrapper = mountCard(group({ theme: { accent: '#c2410c' } }))

      await wrapper.setProps({ theme: null })

      expect(text(wrapper, 'accent').element.value).toBe('')
    })
  })
})
