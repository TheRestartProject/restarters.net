import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import DefaultLayout from '../../app/layouts/default.vue'
import { useOfflineStore } from '../../app/stores/offline.js'
import { AT_REST, STUBS, makeI18n } from '../components/offline/helpers.js'

// The module's body runs only when something asks for it, so this counts fetches.
const loaded = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../app/components/offline/OfflineStatus.vue', async (importOriginal) => {
  loaded.count += 1

  return importOriginal()
})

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
  it('puts the status bar between the top bar and the page', async () => {
    const wrapper = mountLayout({ enabled: true, waiting: 2 })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(true))
    const children = [...wrapper.element.children].map((el) => el.getAttribute('data-testid') || el.tagName.toLowerCase())

    expect(children.slice(0, 3)).toEqual(['navbar', 'offline-status', 'main'])
    expect(wrapper.find('main [data-testid="page"]').exists()).toBe(true)
  })

  it('shows no trace of it, and does not fetch it, when the layer is off', async () => {
    loaded.count = 0
    const wrapper = mountLayout({ enabled: false, unavailable: false, waiting: 2, online: false })
    await flushPromises()

    expect(loaded.count).toBe(0)

    expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
    expect([...wrapper.element.children].map((el) => el.tagName.toLowerCase()).slice(0, 2)).toEqual(['nav', 'main'])
  })

  it('is fetched when the layer failed to open, so the bar can say so', async () => {
    const wrapper = mountLayout({ enabled: false, unavailable: true })

    await vi.waitFor(() => expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(true))
  })
})
