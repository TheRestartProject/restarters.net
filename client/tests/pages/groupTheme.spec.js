import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import GroupViewPage from '../../app/pages/group/view/[id].vue'
import GroupEditPage from '../../app/pages/group/edit/[id].vue'
import EventViewPage from '../../app/pages/party/view/[id].vue'
import EventEditPage from '../../app/pages/party/edit/[id].vue'
import EventCreatePage from '../../app/pages/party/create/[[group_id]].vue'
import EventDuplicatePage from '../../app/pages/party/duplicate/[id].vue'
import { useAuthStore } from '../../app/stores/auth.js'
import { useEventsStore } from '../../app/stores/events.js'
import { useGroupsStore } from '../../app/stores/groups.js'
import { useSessionStore } from '../../app/stores/session.js'
import { useThemeStore } from '../../app/stores/theme.js'
import en from '../../i18n/locales/en.json'
import clientEn from '../../i18n/locales/client-en.json'

// A group's own colours apply on that group's pages and its events' pages. Each
// page hands useGroupTheme the group it has loaded (an event embeds its group),
// and the colours go when the page is left.

const root = document.documentElement
const rsProperties = () => Array.from(root.style).filter((name) => name.startsWith('--rs-'))

const THEMED = { accent: '#c2410c', highlight: '#ffd1dc' }

function mountPage(page) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })

  return shallowMount(page, { global: { plugins: [i18n] } })
}

// A page whose route is `params`, with the stores' fetches left to the test.
function arrange(params) {
  vi.stubGlobal('useRoute', () => ({ params, query: {}, fullPath: '/' }))
  vi.stubGlobal('navigateTo', vi.fn())
}

describe('group pages and their events wear the group\'s colours', () => {
  let groups
  let events
  let theme

  beforeEach(async () => {
    localStorage.clear()
    root.removeAttribute('data-rs-theme')
    root.removeAttribute('data-rs-custom')
    root.removeAttribute('style')
    setActivePinia(createPinia())

    // Whatever else a page asks the API for (attendees, devices, ...) gets an
    // empty answer: these tests are about the colours, not the page's data.
    const api = new Proxy({}, {
      get: () => new Proxy({}, { get: () => vi.fn().mockResolvedValue({ data: [] }) }),
    })
    vi.stubGlobal('useNuxtApp', () => ({ $api: api }))

    groups = useGroupsStore()
    for (const name of ['fetchCurrent', 'fetchStats', 'fetchEvents', 'fetchVolunteers', 'fetchNames', 'fetchMine', 'fetchTags']) {
      groups[name] = vi.fn().mockResolvedValue(null)
    }

    events = useEventsStore()
    for (const name of ['fetchEvent', 'fetchCurrent']) {
      events[name] = vi.fn().mockResolvedValue(null)
    }

    useSessionStore().user = { id: 1, role: 2 }
    useAuthStore().user = { id: 1, role_name: 'Administrator' }
    theme = useThemeStore()

    const plugin = await import('../../app/plugins/theme.client.ts')
    plugin.default()
    await nextTick()
  })

  const cases = [
    {
      name: 'group/view/[id]',
      page: GroupViewPage,
      params: { id: '5' },
      load: (themeValue, id = 5) => { groups.current.data = { id, name: 'G', theme: themeValue, permissions: {} } },
    },
    {
      name: 'group/edit/[id]',
      page: GroupEditPage,
      params: { id: '5' },
      load: (themeValue, id = 5) => { groups.current.data = { id, name: 'G', theme: themeValue, permissions: { can_edit: true } } },
    },
    {
      name: 'party/view/[id]',
      page: EventViewPage,
      params: { id: '9' },
      load: (themeValue, id = 9) => { events.current.data = { id, group: { id: 5, name: 'G', ...(themeValue ? { theme: themeValue } : {}) } } },
    },
    {
      name: 'party/edit/[id]',
      page: EventEditPage,
      params: { id: '9' },
      load: (themeValue, id = 9) => { events.current.data = { id, group: { id: 5, name: 'G', ...(themeValue ? { theme: themeValue } : {}) } } },
    },
    {
      name: 'party/duplicate/[id]',
      page: EventDuplicatePage,
      params: { id: '9' },
      load: (themeValue, id = 9) => { events.current.data = { id, group: { id: 5, name: 'G', ...(themeValue ? { theme: themeValue } : {}) } } },
    },
  ]

  for (const { name, page, params, load } of cases) {
    describe(name, () => {
      it('applies the group\'s colours once its group is loaded, and removes them on leaving', async () => {
        arrange(params)
        const wrapper = mountPage(page)
        await flushPromises()
        expect(theme.groupTheme).toBeNull()

        load(THEMED)
        await nextTick()
        expect(theme.groupTheme).toEqual(THEMED)
        expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')
        expect(root.hasAttribute('data-rs-custom')).toBe(true)

        wrapper.unmount()
        await nextTick()
        expect(theme.groupTheme).toBeNull()
        expect(rsProperties()).toEqual([])
        expect(root.hasAttribute('data-rs-custom')).toBe(false)
      })

      it('leaves nothing on <html> when the next group has no colours', async () => {
        arrange(params)
        load(THEMED)
        const first = mountPage(page)
        await flushPromises()
        expect(root.hasAttribute('data-rs-custom')).toBe(true)
        first.unmount()

        load(null)
        const second = mountPage(page)
        await flushPromises()

        expect(theme.groupTheme).toBeNull()
        expect(rsProperties()).toEqual([])
        expect(root.hasAttribute('data-rs-custom')).toBe(false)
        second.unmount()
      })

      it('does not wear the colours of the group last viewed while this one loads', async () => {
        arrange(params)
        load(THEMED, 777)
        const wrapper = mountPage(page)
        await flushPromises()

        expect(theme.groupTheme).toBeNull()
        expect(rsProperties()).toEqual([])
        wrapper.unmount()
      })

      it('shows none of the group\'s colours when the site turns them off', async () => {
        arrange(params)
        theme.setSite({ theme: { preset: 'classic', groups: false }, logo: null })
        load(THEMED)
        const wrapper = mountPage(page)
        await flushPromises()
        await nextTick()

        expect(root.hasAttribute('data-rs-custom')).toBe(false)
        expect(rsProperties()).toEqual([])
        wrapper.unmount()
      })
    })
  }

  describe('party/create/[[group_id]]', () => {
    it('wears the preselected group\'s colours and removes them on leaving', async () => {
      arrange({ group_id: '5' })
      groups.fetchDetails = vi.fn().mockResolvedValue({ id: 5, name: 'G', theme: THEMED })

      const wrapper = mountPage(EventCreatePage)
      await flushPromises()

      expect(groups.fetchDetails).toHaveBeenCalledWith(5)
      expect(theme.groupTheme).toEqual(THEMED)
      expect(root.hasAttribute('data-rs-custom')).toBe(true)

      wrapper.unmount()
      await nextTick()
      expect(rsProperties()).toEqual([])
      expect(root.hasAttribute('data-rs-custom')).toBe(false)
    })

    it('keeps the site\'s look when no group is preselected', async () => {
      arrange({})
      groups.fetchDetails = vi.fn()

      const wrapper = mountPage(EventCreatePage)
      await flushPromises()

      expect(groups.fetchDetails).not.toHaveBeenCalled()
      expect(theme.groupTheme).toBeNull()
      expect(rsProperties()).toEqual([])
      wrapper.unmount()
    })
  })
})
