import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import SignOutDialog from '../../../app/components/offline/SignOutDialog.vue'
import LogoutPage from '../../../app/pages/logout.vue'
import AppNavbar from '../../../app/components/AppNavbar.vue'
import { useAuthStore } from '../../../app/stores/auth.js'
import { useOfflineStore } from '../../../app/stores/offline.js'
import { useSessionStore } from '../../../app/stores/session.js'
import { AT_REST, STUBS, makeI18n } from './helpers.js'

const tid = (wrapper, id) => wrapper.find(`[data-testid="${id}"]`)

function mountDialog(props = {}, locale = 'en') {
  return mount(SignOutDialog, {
    props: { modelValue: true, count: 3, online: true, ...props },
    global: { plugins: [makeI18n(locale)], stubs: STUBS },
  })
}

describe('SignOutDialog', () => {
  it('only refused items left: does not offer to send, and says they were refused', async () => {
    const wrapper = mountDialog({ count: 1, waiting: 0, remaining: 1 })

    expect(tid(wrapper, 'offline-signout-send').exists()).toBe(false)
    expect(tid(wrapper, 'offline-signout-body').text()).toBe('1 item was refused and has not been sent.')
    expect(tid(wrapper, 'offline-signout-stay').exists()).toBe(true)
    expect(tid(wrapper, 'offline-signout-anyway').exists()).toBe(true)
    expect(tid(wrapper, 'offline-signout-still-waiting').text()).toBe('1 item could not be sent.')
  })

  it('opens with focus on its title, never on a button: a focused main button loses its words in the classic look', () => {
    for (const props of [{}, { online: false }, { count: 1, waiting: 0, remaining: 1 }]) {
      const wrapper = mountDialog(props)
      const title = tid(wrapper, 'offline-signout-title')

      expect(title.text()).toBe('Sign out?')
      expect(title.attributes('tabindex')).toBe('-1')
      expect(wrapper.find('[role="dialog"]').attributes('data-focus')).toBe(`#${title.attributes('id')}`)
      expect(wrapper.findAll('button').filter((button) => button.attributes('id') === title.attributes('id'))).toEqual([])
    }
  })

  it('online: offers to send first, as the main button', async () => {
    const wrapper = mountDialog()

    expect(tid(wrapper, 'offline-signout-body').text()).toBe('3 items have not been sent.')
    expect(tid(wrapper, 'offline-signout-send').text()).toBe('Send now, then sign out')
    expect(tid(wrapper, 'offline-signout-send').attributes('variant')).toBe('primary')
    expect(tid(wrapper, 'offline-signout-anyway').text()).toBe('Sign out anyway')
    expect(tid(wrapper, 'offline-signout-stay').exists()).toBe(false)

    await tid(wrapper, 'offline-signout-send').trigger('click')
    await tid(wrapper, 'offline-signout-anyway').trigger('click')
    expect(wrapper.emitted('send')).toHaveLength(1)
    expect(wrapper.emitted('anyway')).toHaveLength(1)
  })

  it('no signal: says the items stay on the phone, and makes staying the main button', async () => {
    const wrapper = mountDialog({ online: false, count: 3 })

    expect(tid(wrapper, 'offline-signout-body').text()).toBe(
      '3 items have not been sent. If you sign out they stay on this phone until you sign in here again.',
    )
    expect(tid(wrapper, 'offline-signout-stay').text()).toBe('Stay signed in')
    expect(tid(wrapper, 'offline-signout-stay').attributes('variant')).toBe('primary')
    expect(tid(wrapper, 'offline-signout-anyway').text()).toBe('Sign out anyway')
    expect(tid(wrapper, 'offline-signout-send').exists()).toBe(false)

    await tid(wrapper, 'offline-signout-stay').trigger('click')
    expect(wrapper.emitted('stay')).toHaveLength(1)
  })

  it('uses the singular for one item', () => {
    expect(tid(mountDialog({ count: 1 }), 'offline-signout-body').text()).toBe('1 item has not been sent.')
    expect(tid(mountDialog({ count: 1, online: false }), 'offline-signout-body').text()).toBe(
      '1 item has not been sent. If you sign out it stays on this phone until you sign in here again.',
    )
  })

  it('shows what is left, as an alert, and cannot be pressed while sending', () => {
    const wrapper = mountDialog({ remaining: 2, busy: true })

    expect(tid(wrapper, 'offline-signout-still-waiting').text()).toBe('Not everything was sent. 2 items are still waiting.')
    expect(tid(wrapper, 'offline-signout-still-waiting').attributes('role')).toBe('alert')
    expect(tid(wrapper, 'offline-signout-send').text()).toBe('Sending…')
    expect(tid(wrapper, 'offline-signout-send').attributes('disabled')).toBeDefined()
    expect(tid(wrapper, 'offline-signout-anyway').attributes('disabled')).toBeDefined()
  })

  it('reads in French', () => {
    const wrapper = mountDialog({ locale: 'fr' }, 'fr')

    expect(tid(wrapper, 'offline-signout-body').text()).toBe("3 objets n'ont pas été envoyés.")
    expect(tid(wrapper, 'offline-signout-send').text()).toBe('Envoyer, puis me déconnecter')
  })
})

// The three outcomes, and the cases where nothing changes, through the pages
// that use the dialog.
describe('signing out with items on the phone', () => {
  let navigateToMock
  let auth
  let offline

  function setup(state = {}) {
    const pinia = createPinia()
    setActivePinia(pinia)
    navigateToMock = vi.fn()
    vi.stubGlobal('navigateTo', navigateToMock)
    auth = useAuthStore()
    auth.logout = vi.fn().mockResolvedValue()
    offline = useOfflineStore()
    offline.$patch({ ...AT_REST, ...state })
    offline.sendNow = vi.fn().mockResolvedValue()

    return pinia
  }

  const mountLogout = (pinia, locale = 'en') =>
    mount(LogoutPage, { global: { plugins: [pinia, makeI18n(locale)], stubs: STUBS } })

  it('signs out as today when nothing is waiting', async () => {
    const pinia = setup()
    const wrapper = mountLogout(pinia)
    await flushPromises()

    expect(auth.logout).toHaveBeenCalledWith()
    expect(navigateToMock).toHaveBeenCalledWith('/login', { replace: true })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('signs out as today when the layer is off, even with stale counts', async () => {
    const pinia = setup({ enabled: false, waiting: 2, waitingItems: 2, failed: 1, failedItems: 1, unsentItems: 3 })
    const wrapper = mountLogout(pinia)
    await flushPromises()

    expect(auth.logout).toHaveBeenCalledWith()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('asks first when items are waiting or not sent, and does not sign out yet', async () => {
    const pinia = setup({ waiting: 2, waitingItems: 2, failed: 1, failedItems: 1, unsentItems: 3 })
    const wrapper = mountLogout(pinia)
    await flushPromises()

    expect(auth.logout).not.toHaveBeenCalled()
    expect(tid(wrapper, 'offline-signout-body').text()).toBe('3 items have not been sent.')

    const failedOnly = mountLogout(setup({ failed: 1, failedItems: 1, unsentItems: 1 }))
    await flushPromises()
    expect(auth.logout).not.toHaveBeenCalled()
    expect(tid(failedOnly, 'offline-signout-body').text()).toBe('1 item was refused and has not been sent.')
  })

  it('"Send now, then sign out" signs out when nothing is left', async () => {
    const pinia = setup({ waiting: 2, waitingItems: 2, unsentItems: 2 })
    const wrapper = mountLogout(pinia)
    await flushPromises()
    offline.sendNow = vi.fn(async () => offline.$patch({ waiting: 0, waitingItems: 0, unsentItems: 0 }))

    await tid(wrapper, 'offline-signout-send').trigger('click')
    await flushPromises()

    expect(offline.sendNow).toHaveBeenCalledTimes(1)
    expect(auth.logout).toHaveBeenCalledTimes(1)
    expect(auth.logout).toHaveBeenCalledWith()
    expect(navigateToMock).toHaveBeenCalledWith('/login', { replace: true })
  })

  it('"Send now, then sign out" stays and says so when something is left', async () => {
    const pinia = setup({ waiting: 3, waitingItems: 3, unsentItems: 3 })
    const wrapper = mountLogout(pinia)
    await flushPromises()
    offline.sendNow = vi.fn(async () => offline.$patch({ waiting: 1, waitingItems: 1, failed: 1, failedItems: 1, unsentItems: 2 }))

    await tid(wrapper, 'offline-signout-send').trigger('click')
    await flushPromises()

    expect(auth.logout).not.toHaveBeenCalled()
    expect(tid(wrapper, 'offline-signout-still-waiting').text()).toBe('Not everything was sent. 2 items are still waiting.')
    expect(tid(wrapper, 'offline-signout-anyway').exists()).toBe(true)
  })

  it('"Send now, then sign out" stays when sending itself throws', async () => {
    const pinia = setup({ waiting: 1, waitingItems: 1, unsentItems: 1 })
    const wrapper = mountLogout(pinia)
    await flushPromises()
    offline.sendNow = vi.fn().mockRejectedValue(new Error('no signal'))

    await tid(wrapper, 'offline-signout-send').trigger('click')
    await flushPromises()

    expect(auth.logout).not.toHaveBeenCalled()
    expect(tid(wrapper, 'offline-signout-still-waiting').text()).toContain('1 item is still waiting')
  })

  it('closing the dialog while sending means staying: the send finishing does not sign out', async () => {
    const pinia = setup({ waiting: 2, waitingItems: 2, unsentItems: 2 })
    const wrapper = mountLogout(pinia)
    await flushPromises()
    let finish
    offline.sendNow = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = () => {
            offline.$patch({ waiting: 0, waitingItems: 0, unsentItems: 0 })
            resolve()
          }
        }),
    )

    await tid(wrapper, 'offline-signout-send').trigger('click')
    wrapper.findComponent(SignOutDialog).vm.$emit('stay')
    finish()
    await flushPromises()

    expect(auth.logout).not.toHaveBeenCalled()
  })

  it('cannot be dismissed by Escape, the corner button or a tap outside while sending', () => {
    const busy = mountDialog({ busy: true }).find('[role="dialog"]')
    const idle = mountDialog({ busy: false }).find('[role="dialog"]')

    for (const name of ['no-close-on-esc', 'no-close-on-backdrop', 'hide-header-close']) {
      expect(busy.attributes(name)).toBeDefined()
      expect(idle.attributes(name) ?? 'false').toBe('false')
    }
  })

  it('"Sign out anyway" keeps the unsent items on the phone', async () => {
    const pinia = setup({ waiting: 2, waitingItems: 2, unsentItems: 2 })
    const wrapper = mountLogout(pinia)
    await flushPromises()

    await tid(wrapper, 'offline-signout-anyway').trigger('click')
    await flushPromises()

    expect(offline.sendNow).not.toHaveBeenCalled()
    expect(auth.logout).toHaveBeenCalledWith({ keepUnsent: true })
    expect(navigateToMock).toHaveBeenCalledWith('/login', { replace: true })
  })

  it('with no signal, "Stay signed in" leaves the sign-out page without signing out', async () => {
    const pinia = setup({ waiting: 2, waitingItems: 2, online: false, unsentItems: 2 })
    const wrapper = mountLogout(pinia)
    await flushPromises()

    await tid(wrapper, 'offline-signout-stay').trigger('click')
    await flushPromises()

    expect(auth.logout).not.toHaveBeenCalled()
    expect(navigateToMock).toHaveBeenCalledWith('/', { replace: true })
  })

  describe('from the navbar', () => {
    function mountNavbar(pinia) {
      useSessionStore().user = { id: 5, name: 'Jane', role_name: 'Restarter', networks: [] }
      auth.user = useSessionStore().user
      auth.token = 'tok'

      return mount(AppNavbar, { global: { plugins: [pinia, makeI18n()], stubs: STUBS } })
    }

    it('signs out straight away when nothing is waiting', async () => {
      const wrapper = mountNavbar(setup())
      await wrapper.find('[data-testid="nav-logout"]').trigger('click')
      await flushPromises()

      expect(auth.logout).toHaveBeenCalledWith()
      expect(navigateToMock).toHaveBeenCalledWith('/login')
      expect(wrapper.find('[data-testid="offline-signout-dialog"]').exists()).toBe(false)
    })

    it('asks first when items are waiting, then signs out anyway on request', async () => {
      const wrapper = mountNavbar(setup({ waiting: 2, waitingItems: 2, unsentItems: 2 }))
      await wrapper.find('[data-testid="nav-logout"]').trigger('click')
      await flushPromises()

      expect(auth.logout).not.toHaveBeenCalled()
      expect(tid(wrapper, 'offline-signout-body').text()).toBe('2 items have not been sent.')

      await tid(wrapper, 'offline-signout-anyway').trigger('click')
      await flushPromises()

      expect(auth.logout).toHaveBeenCalledWith({ keepUnsent: true })
      expect(navigateToMock).toHaveBeenCalledWith('/login')
    })

    it('stays signed in and closes the dialog when asked to stay', async () => {
      const wrapper = mountNavbar(setup({ waiting: 2, waitingItems: 2, online: false, unsentItems: 2 }))
      await wrapper.find('[data-testid="nav-logout"]').trigger('click')
      await flushPromises()
      await tid(wrapper, 'offline-signout-stay').trigger('click')
      await flushPromises()

      expect(auth.logout).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="offline-signout-dialog"]').exists()).toBe(false)
    })
  })
})
