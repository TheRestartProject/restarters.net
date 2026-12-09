import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it } from 'vitest'
import DefaultLayout from '../../app/layouts/default.vue'
import { useOfflineStore } from '../../app/stores/offline.js'
import { AT_REST, STUBS, makeI18n } from '../components/offline/helpers.js'

function mountLayout(state) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useOfflineStore().$patch({ ...AT_REST, ...state })

  return mount(DefaultLayout, {
    slots: { default: '<p data-testid="page">The page</p>' },
    global: {
      plugins: [pinia, makeI18n()],
      stubs: {
        ...STUBS,
        AppNavbar: { template: '<nav data-testid="navbar" />' },
        AppFooter: { template: '<footer />' },
        ToastContainer: { template: '<div />' },
        CookieConsent: { template: '<div />' },
      },
    },
  })
}

describe('layouts/default', () => {
  it('puts the status bar between the top bar and the page', () => {
    const wrapper = mountLayout({ waiting: 2 })
    const children = [...wrapper.element.children].map((el) => el.getAttribute('data-testid') || el.tagName.toLowerCase())

    expect(children.slice(0, 3)).toEqual(['navbar', 'offline-status', 'main'])
    expect(wrapper.find('main [data-testid="page"]').exists()).toBe(true)
  })

  it('shows no trace of it when the layer is off', () => {
    const wrapper = mountLayout({ enabled: false, waiting: 2, online: false })

    expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
    expect([...wrapper.element.children].map((el) => el.tagName.toLowerCase()).slice(0, 2)).toEqual(['nav', 'main'])
  })
})
