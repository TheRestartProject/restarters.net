import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ConfirmEmailBanner from '../../app/components/ConfirmEmailBanner.vue'
import { useAuthStore } from '../../app/stores/auth.js'
import en from '../../i18n/locales/en.json'
import clientEn from '../../i18n/locales/client-en.json'

const BButtonStub = { template: '<button v-bind="$attrs"><slot /></button>' }

function mountBanner(resendConfirmation = vi.fn(), sessionFetch = vi.fn().mockResolvedValue({ data: {} })) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })
  vi.stubGlobal('useNuxtApp', () => ({ $api: { auth: { resendConfirmation }, session: { fetch: sessionFetch } } }))

  return mount(ConfirmEmailBanner, {
    global: { plugins: [i18n], stubs: { BButton: BButtonStub } },
  })
}

function signIn(user) {
  const auth = useAuthStore()
  auth.token = 'tok'
  auth.user = user
}

describe('ConfirmEmailBanner', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('is hidden when nobody is signed in', () => {
    expect(mountBanner().find('[data-testid="confirm-email-banner"]').exists()).toBe(false)
  })

  it('is hidden for a confirmed account, and while the session is still loading', () => {
    signIn({ id: 1, email: 'old@example.com', email_confirmed: true })
    expect(mountBanner().find('[data-testid="confirm-email-banner"]').exists()).toBe(false)

    signIn({ id: 1, email: 'old@example.com' })
    expect(mountBanner().find('[data-testid="confirm-email-banner"]').exists()).toBe(false)
  })

  it('asks an unconfirmed account to confirm, naming the address', () => {
    signIn({ id: 2, email: 'new@example.com', email_confirmed: false })
    const banner = mountBanner().find('[data-testid="confirm-email-banner"]')

    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('new@example.com')
  })

  it('sends the email again and says so', async () => {
    signIn({ id: 2, email: 'new@example.com', email_confirmed: false })
    const resend = vi.fn().mockResolvedValue({ data: { already_confirmed: false }, message: 'We have sent you a new confirmation email.' })
    const wrapper = mountBanner(resend)

    await wrapper.find('[data-testid="confirm-email-resend"]').trigger('click')
    await flushPromises()

    expect(resend).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="confirm-email-resend-message"]').text()).toBe('We have sent you a new confirmation email.')
    expect(wrapper.find('[data-testid="confirm-email-resend"]').exists()).toBe(false)
  })

  it('shows the API message when it has been asked too often', async () => {
    signIn({ id: 2, email: 'new@example.com', email_confirmed: false })
    const resend = vi.fn().mockRejectedValue({ status: 429, data: { message: 'Please try again in an hour.' } })
    const wrapper = mountBanner(resend)

    await wrapper.find('[data-testid="confirm-email-resend"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="confirm-email-resend-message"]').text()).toBe('Please try again in an hour.')
  })

  it('refreshes the session when the address turns out to be confirmed already', async () => {
    signIn({ id: 2, email: 'new@example.com', email_confirmed: false })
    const resend = vi.fn().mockResolvedValue({ data: { already_confirmed: true }, message: 'Already confirmed.' })
    const sessionFetch = vi.fn().mockResolvedValue({ data: { user: { id: 2, email: 'new@example.com', email_confirmed: true } } })
    const wrapper = mountBanner(resend, sessionFetch)

    await wrapper.find('[data-testid="confirm-email-resend"]').trigger('click')
    await flushPromises()

    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="confirm-email-banner"]').exists()).toBe(false)
  })
})
