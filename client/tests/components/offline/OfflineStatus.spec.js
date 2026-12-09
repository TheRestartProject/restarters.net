import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import OfflineStatus from '../../../app/components/offline/OfflineStatus.vue'
import { useOfflineStore } from '../../../app/stores/offline.js'
import { applyMomentLocale } from '../../../app/utils/momentLocale.js'
import { AT_REST, STUBS, makeI18n } from './helpers.js'

function mountBar(state = {}, locale = 'en') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useOfflineStore()
  store.$patch({ ...AT_REST, ...state })

  const wrapper = mount(OfflineStatus, { global: { plugins: [pinia, makeI18n(locale)], stubs: STUBS } })

  return { wrapper, store }
}

const bar = (wrapper) => wrapper.find('[data-testid="offline-status"]')
const words = (wrapper) => wrapper.find('[data-testid="offline-status-text"]').text()

describe('OfflineStatus', () => {
  afterEach(() => {
    vi.useRealTimers()
    applyMomentLocale('en')
  })

  // The table of what the bar says, one row per kind.
  it.each([
    ['not-sent', { failed: 3, failedItems: 3, unsentItems: 3 }, '3 items not sent. Tap to fix.', 'alert', 'warning'],
    ['sign-in', { needsSignIn: true, waiting: 2, waitingItems: 2, unsentItems: 2 }, 'Sign in again to send 2 items.', 'status', 'warning'],
    ['consent', { needsConsent: true, waiting: 2, waitingItems: 2, unsentItems: 2 }, 'Finish the consent form to send 2 items.', 'status', 'warning'],
    ['sending', { sending: true, waiting: 4, waitingItems: 4, unsentItems: 4 }, 'Sending 4 items…', 'status', 'sending'],
    ['waiting-no-signal', { waiting: 5, waitingItems: 5, online: false, unsentItems: 5 }, 'No signal. 5 items waiting to send.', 'status', 'clock'],
    ['waiting', { waiting: 6, waitingItems: 6, unsentItems: 6 }, '6 items waiting to send.', 'status', 'clock'],
    ['no-signal-not-saved', { online: false, notSaved: true }, "No signal. This page isn't saved on this phone.", 'status', 'no-signal'],
    ['no-signal', { online: false }, 'No signal.', 'status', 'no-signal'],
    ['unavailable', { unavailable: true }, "Saved items can't be used on this phone right now.", 'status', 'no-signal'],
  ])('shows %s: words, role and an icon', (kind, state, text, role, icon) => {
    const { wrapper } = mountBar(state)

    expect(bar(wrapper).attributes('data-kind')).toBe(kind)
    expect(words(wrapper)).toBe(text)
    expect(bar(wrapper).attributes('role')).toBe(role)
    expect(wrapper.find('[data-testid="offline-status-icon"]').attributes('data-icon')).toBe(icon)
    expect(wrapper.find('[data-testid="offline-status-icon"]').attributes('aria-hidden')).toBe('true')
  })

  it('is polite for a status and assertive only for the not-sent alert', () => {
    expect(bar(mountBar({ waiting: 1, waitingItems: 1, unsentItems: 1 }).wrapper).attributes('aria-live')).toBe('polite')
    expect(bar(mountBar({ failed: 1, failedItems: 1, unsentItems: 1 }).wrapper).attributes('aria-live')).toBe('assertive')
  })

  it('uses the singular for one item', () => {
    expect(words(mountBar({ failed: 1, failedItems: 1, unsentItems: 1 }).wrapper)).toBe('1 item not sent. Tap to fix.')
    expect(words(mountBar({ waiting: 1, waitingItems: 1, unsentItems: 1 }).wrapper)).toBe('1 item waiting to send.')
    expect(words(mountBar({ sending: true, waiting: 1, waitingItems: 1, unsentItems: 1 }).wrapper)).toBe('Sending 1 item…')
    expect(words(mountBar({ needsSignIn: true, waiting: 1, waitingItems: 1, unsentItems: 1 }).wrapper)).toBe('Sign in again to send 1 item.')
    expect(words(mountBar({ waiting: 1, waitingItems: 1, online: false, unsentItems: 1 }).wrapper)).toBe('No signal. 1 item waiting to send.')
  })

  it('reads in French, with the plural rule of the language', () => {
    expect(words(mountBar({ failed: 1, failedItems: 1, unsentItems: 1 }, 'fr').wrapper)).toBe('1 objet non envoyé. Touchez pour corriger.')
    expect(words(mountBar({ failed: 2, failedItems: 2, unsentItems: 2 }, 'fr').wrapper)).toBe('2 objets non envoyés. Touchez pour corriger.')
    expect(words(mountBar({ online: false }, 'fr').wrapper)).toBe('Pas de réseau.')
  })

  it('is one real button, at least a button element, that opens nothing else', () => {
    const { wrapper } = mountBar({ waiting: 2, waitingItems: 2, unsentItems: 2 })
    const button = wrapper.find('button')

    expect(button.exists()).toBe(true)
    expect(button.attributes('type')).toBe('button')
    expect(button.element.parentElement).toBe(bar(wrapper).element)
    expect(button.text()).toBe('2 items waiting to send.')
  })

  describe('says when a saved page was saved', () => {
    it('today', () => {
      const savedAt = new Date()
      savedAt.setHours(10, 32, 0, 0)
      const { wrapper } = mountBar({ online: false, servedFromCache: { savedAt: savedAt.getTime() } })

      expect(bar(wrapper).attributes('data-kind')).toBe('no-signal-saved')
      expect(words(wrapper)).toBe('No signal. Showing what was saved today at 10:32.')
    })

    it('on an earlier day, with the weekday and date', () => {
      const savedAt = new Date(2025, 11, 9, 10, 32).getTime()

      expect(words(mountBar({ online: false, servedFromCache: { savedAt } }).wrapper)).toBe(
        'No signal. Showing what was saved on Tue 9 Dec at 10:32.',
      )
    })

    it('in French with the date in French', () => {
      applyMomentLocale('fr')
      const savedAt = new Date(2025, 11, 9, 10, 32).getTime()

      expect(words(mountBar({ online: false, servedFromCache: { savedAt } }, 'fr').wrapper)).toBe(
        'Pas de réseau. Page enregistrée le mar. 9 déc. à 10:32.',
      )
    })
  })

  describe('shows no trace when there is nothing to say', () => {
    it('renders nothing when all is well', () => {
      const { wrapper } = mountBar({})

      expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
      expect(wrapper.html()).not.toContain('button')
    })

    it('renders nothing when the layer is off, whatever the other state says', () => {
      const { wrapper } = mountBar({ enabled: false, waiting: 3, waitingItems: 3, failed: 1, failedItems: 1, online: false, unsentItems: 4 })

      expect(wrapper.html().replaceAll('<!--v-if-->', '').trim()).toBe('')
    })
  })

  describe('"All sent."', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 11, 9, 12, 0, 0))
    })

    it('goes by itself after a few seconds, with nothing else changing', async () => {
      const { wrapper } = mountBar({ allSentAt: Date.now() })

      expect(words(wrapper)).toBe('All sent.')
      expect(bar(wrapper).attributes('data-kind')).toBe('all-sent')
      expect(wrapper.find('[data-testid="offline-status-icon"]').attributes('data-icon')).toBe('tick')

      await vi.advanceTimersByTimeAsync(5000)
      expect(words(wrapper)).toBe('All sent.')

      await vi.advanceTimersByTimeAsync(4000)
      await nextTick()
      expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
    })

    it('stops its timer once the message has gone, and runs none for other states', async () => {
      const { wrapper } = mountBar({ allSentAt: Date.now() })
      expect(vi.getTimerCount()).toBe(1)

      await vi.advanceTimersByTimeAsync(10000)
      expect(vi.getTimerCount()).toBe(0)
      wrapper.unmount()

      mountBar({ waiting: 2, waitingItems: 2, unsentItems: 2 })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('stops its timer when the bar is taken away', () => {
      const { wrapper } = mountBar({ allSentAt: Date.now() })
      wrapper.unmount()

      expect(vi.getTimerCount()).toBe(0)
    })

    it('shows it when the last item goes, even though the bar was showing something else', async () => {
      const { wrapper, store } = mountBar({ waiting: 2, waitingItems: 2, unsentItems: 2 })
      expect(words(wrapper)).toBe('2 items waiting to send.')

      store.$patch({ waiting: 0, waitingItems: 0, unsentItems: 0 })
      store.markAllSent(Date.now())
      await nextTick()
      expect(words(wrapper)).toBe('All sent.')

      await vi.advanceTimersByTimeAsync(9000)
      await nextTick()
      expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
    })
  })

  it('opens the sheet when the bar is pressed, and the sheet stays if the bar goes away', async () => {
    const { wrapper, store } = mountBar({ waiting: 2, waitingItems: 2, unsentItems: 2 })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    await wrapper.find('button').trigger('click')
    expect(wrapper.find('[role="dialog"]').text()).toContain('Saved on this phone')

    store.$patch({ waiting: 0, waitingItems: 0, unsentItems: 0 })
    await nextTick()
    expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
  })

  it('opens the sheet when asked from elsewhere, with no bar showing, and tells the store when it closes', async () => {
    const { wrapper, store } = mountBar({})
    expect(wrapper.find('[data-testid="offline-status"]').exists()).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    store.openSheet()
    await nextTick()
    expect(wrapper.find('[role="dialog"]').text()).toContain('Saved on this phone')

    await wrapper.findComponent({ name: 'SyncSheet' }).vm.$emit('update:modelValue', false)
    expect(store.sheetOpen).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('closes the sheet when the page changes to one without the bar, so it does not reopen by itself later', async () => {
    const { wrapper, store } = mountBar({ waiting: 1, waitingItems: 1, unsentItems: 1 })
    await wrapper.find('button').trigger('click')
    expect(store.sheetOpen).toBe(true)

    // The sign-in page uses another layout: the bar and its sheet are unmounted.
    wrapper.unmount()

    expect(store.sheetOpen).toBe(false)
  })

  it('pressing the bar opens the same sheet the store knows about', async () => {
    const { wrapper, store } = mountBar({ waiting: 1, waitingItems: 1, unsentItems: 1 })

    await wrapper.find('button').trigger('click')

    expect(store.sheetOpen).toBe(true)
  })

  it('gives focus back to the bar when the sheet closes', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)

    const pinia = createPinia()
    setActivePinia(pinia)
    useOfflineStore().$patch({ ...AT_REST, waiting: 2, waitingItems: 2, unsentItems: 2 })
    const attached = mount(OfflineStatus, {
      attachTo: host,
      global: { plugins: [pinia, makeI18n()], stubs: STUBS },
    })

    await attached.find('[data-testid="offline-status-button"]').trigger('click')
    await attached.findComponent({ name: 'SyncSheet' }).vm.$emit('hidden')
    await nextTick()
    await nextTick()

    expect(document.activeElement).toBe(attached.find('[data-testid="offline-status-button"]').element)
    attached.unmount()
    host.remove()
  })

  // The navbar is one stacking context at 1000 and its menus drop over the
  // bar's position. The bar comes after the navbar in the page, so at the same
  // level it is drawn on top of those menus: it has to be strictly lower.
  it('stacks below the navbar, whose dropdown menus open over it', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const source = readFileSync(resolve(process.cwd(), 'app/components/offline/OfflineStatus.vue'), 'utf8')
    const navbar = readFileSync(resolve(process.cwd(), 'app/assets/css/_navigation-bar.scss'), 'utf8')
    const bar = Number(/\.offline-status \{[^}]*?z-index:\s*(\d+)/s.exec(source)[1])
    const nav = Number(/\.nav-wrapper[^{]*\{[^}]*?z-index:\s*(\d+)/s.exec(navbar)[1])

    expect(bar).toBeLessThan(nav)
  })
})
