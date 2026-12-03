import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ConfirmEmailPage from '../../../app/pages/user/confirm-email.vue'
import { useAuthStore } from '../../../app/stores/auth.js'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

const LINK = { id: '12', hash: 'abc', expires: '1893456000', signature: 'sig' }

const NuxtLinkStub = { props: ['to'], template: '<a :href="to" v-bind="$attrs"><slot /></a>' }
const BButtonStub = { template: '<button v-bind="$attrs"><slot /></button>' }

function mountPage({ query = LINK, confirmEmail = vi.fn().mockResolvedValue({ data: { confirmed: true } }), resendConfirmation = vi.fn(), sessionFetch = vi.fn().mockResolvedValue({ data: { user: { id: 12, email_confirmed: true } } }) } = {}) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })
  vi.stubGlobal('useRoute', () => ({ query, params: {}, fullPath: '/user/confirm-email' }))
  vi.stubGlobal('useNuxtApp', () => ({
    $api: { auth: { confirmEmail, resendConfirmation }, session: { fetch: sessionFetch } },
  }))

  return mount(ConfirmEmailPage, {
    global: { plugins: [i18n], stubs: { NuxtLink: NuxtLinkStub, BButton: BButtonStub } },
  })
}

describe('pages/user/confirm-email', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('confirms with the link parameters and offers to sign in when signed out', async () => {
    const confirmEmail = vi.fn().mockResolvedValue({ data: { confirmed: true } })
    const sessionFetch = vi.fn()
    const wrapper = mountPage({ confirmEmail, sessionFetch })
    await flushPromises()

    expect(confirmEmail).toHaveBeenCalledWith(LINK)
    expect(wrapper.find('[data-testid="confirm-email-done"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="confirm-email-sign-in"]').exists()).toBe(true)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('refreshes the session of a signed-in user so the banner goes', async () => {
    const auth = useAuthStore()
    auth.token = 'tok'
    auth.user = { id: 12, email: 'new@example.com', email_confirmed: false }
    const sessionFetch = vi.fn().mockResolvedValue({ data: { user: { id: 12, email: 'new@example.com', email_confirmed: true } } })
    const wrapper = mountPage({ sessionFetch })
    await flushPromises()

    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(auth.user.email_confirmed).toBe(true)
    expect(wrapper.find('[data-testid="confirm-email-continue"]').attributes('href')).toBe('/dashboard')
  })

  it('says the link does not work, without calling the API, when parameters are missing', async () => {
    const confirmEmail = vi.fn()
    const wrapper = mountPage({ query: { id: '12', hash: 'abc' }, confirmEmail })
    await flushPromises()

    expect(confirmEmail).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="confirm-email-invalid"]').exists()).toBe(true)
  })

  it('says the link does not work when the API refuses it, and lets a signed-in user ask for a new one', async () => {
    const auth = useAuthStore()
    auth.token = 'tok'
    auth.user = { id: 12, email: 'new@example.com', email_confirmed: false }
    const confirmEmail = vi.fn().mockRejectedValue({ status: 422, data: { message: 'invalid' } })
    const resendConfirmation = vi.fn().mockResolvedValue({ data: { already_confirmed: false }, message: 'Sent.' })
    const wrapper = mountPage({ confirmEmail, resendConfirmation })
    await flushPromises()

    expect(wrapper.find('[data-testid="confirm-email-invalid"]').exists()).toBe(true)
    await wrapper.find('[data-testid="confirm-email-resend"]').trigger('click')
    await flushPromises()

    expect(resendConfirmation).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="confirm-email-resend-message"]').text()).toBe('Sent.')
  })

  it('offers to sign in after a refused link when signed out', async () => {
    const confirmEmail = vi.fn().mockRejectedValue({ status: 422 })
    const wrapper = mountPage({ confirmEmail })
    await flushPromises()

    expect(wrapper.find('[data-testid="confirm-email-invalid"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="confirm-email-sign-in"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="confirm-email-resend"]').exists()).toBe(false)
  })
})
