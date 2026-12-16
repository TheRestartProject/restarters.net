import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import EventEditPage from '../../../app/pages/party/edit/[id].vue'
import { useEventsStore } from '../../../app/stores/events.js'
import { useGroupsStore } from '../../../app/stores/groups.js'
import { useAuthStore } from '../../../app/stores/auth.js'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

const NuxtLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' }
const BAlertStub = { template: '<div><slot /></div>' }
const BButtonStub = { template: '<button v-bind="$attrs"><slot /></button>' }
const EventFormStub = {
  props: ['eventId', 'initialEvent', 'isAdmin'],
  emits: ['updated'],
  template: '<button data-testid="stub-updated" @click="$emit(\'updated\', eventId)" />',
}
const TusImageUploadStub = {
  props: { dropzone: Boolean, message: String, hint: String, inputId: String },
  emits: ['uploaded', 'upload-error'],
  template:
    '<div><button data-testid="stub-upload-ok" @click="$emit(\'uploaded\', { uploadKey: \'key123\' })" /><button data-testid="stub-upload-fail" @click="$emit(\'upload-error\', \'boom\')" /></div>',
}

const GLOBAL_STUBS = {
  NuxtLink: NuxtLinkStub,
  BAlert: BAlertStub,
  BButton: BButtonStub,
  EventForm: EventFormStub,
  TusImageUpload: TusImageUploadStub,
}

const BASE_EVENT = {
  id: 5,
  title: 'Repair Café',
  group: { id: 9, name: 'Acme Restarters' },
}

function mountNow() {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })

  return mount(EventEditPage, {
    global: {
      plugins: [i18n],
      stubs: GLOBAL_STUBS,
    },
  })
}

// Mounted once the page's own fetch has settled, as a visitor sees it.
async function mountPage() {
  const wrapper = mountNow()
  await flushPromises()
  return wrapper
}

describe('pages/party/edit/[id]', () => {
  let eventsStore
  let groupsStore
  let authStore
  let mockApi

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('useRoute', () => ({ params: { id: '5' }, query: {}, fullPath: '/party/edit/5' }))
    vi.stubGlobal('navigateTo', vi.fn())

    // The Event log tab calls $api.event.audits(id) lazily on first open.
    mockApi = { event: { audits: vi.fn().mockResolvedValue({ data: [] }) } }
    vi.stubGlobal('useNuxtApp', () => ({ $api: mockApi }))

    eventsStore = useEventsStore()
    eventsStore.fetchEvent = vi.fn().mockResolvedValue(BASE_EVENT)
    eventsStore.uploadEventImage = vi.fn().mockResolvedValue({ image_url: '/uploads/mid_x.png' })

    // Host status now comes from the UNCAPPED memberships list
    // (GET /api/v2/users/me/groups via groupsStore), not the capped dashboard
    // your_groups. Default: no memberships.
    groupsStore = useGroupsStore()
    groupsStore.memberships = []
    groupsStore.fetchMemberships = vi.fn(function () {
      return Promise.resolve(this.memberships)
    })

    authStore = useAuthStore()
    authStore.user = { role_name: 'Administrator' }
  })

  it('fetches the event for the routed id on mount', async () => {
    await mountPage()
    expect(eventsStore.fetchEvent).toHaveBeenCalledWith(5)
  })

  it('shows a loading skeleton while loading', async () => {
    eventsStore.current.loading = true
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="event-edit-loading"]').exists()).toBe(true)
  })

  it('shows a loading skeleton while a different event is still in the store', async () => {
    eventsStore.current.data = { ...BASE_EVENT, id: 99 }
    eventsStore.current.loading = true
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="event-edit-loading"]').exists()).toBe(true)
  })

  // The form copies the event once, when it mounts. Seeded from the copy the
  // event's own page fetched earlier, a save would write back stale values.
  it('waits for its own fetch before showing the form, even when the store already holds the event', async () => {
    let finishFetch
    eventsStore.current.data = { ...BASE_EVENT, title: 'Old title' }
    eventsStore.fetchEvent = vi.fn(
      () =>
        new Promise((resolve) => {
          finishFetch = () => {
            eventsStore.current.data = BASE_EVENT
            resolve(BASE_EVENT)
          }
        }),
    )
    const wrapper = mountNow()
    await flushPromises()
    expect(wrapper.find('[data-testid="event-edit-loading"]').exists()).toBe(true)
    expect(wrapper.findComponent(EventFormStub).exists()).toBe(false)

    finishFetch()
    await flushPromises()
    expect(wrapper.find('[data-testid="event-edit-loading"]').exists()).toBe(false)
    expect(wrapper.findComponent(EventFormStub).props('initialEvent')).toEqual(BASE_EVENT)
  })

  it('shows the error rather than the placeholder when its fetch fails', async () => {
    eventsStore.fetchEvent = vi.fn(() => {
      eventsStore.current.error = { status: 500 }
      return Promise.reject(new Error('boom'))
    })
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="event-edit-loading"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="event-edit-error"]').exists()).toBe(true)
  })

  it('shows an error state with a retry button', async () => {
    eventsStore.current.error = { status: 404 }
    const wrapper = await mountPage()

    expect(wrapper.find('[data-testid="event-edit-error"]').exists()).toBe(true)
    await wrapper.find('[data-testid="event-edit-retry"]').trigger('click')
    expect(eventsStore.fetchEvent).toHaveBeenCalledTimes(2)
  })

  it('shows a forbidden message instead of the form when the user neither administers nor hosts the group', async () => {
    authStore.user = { role_name: 'Host' }
    groupsStore.memberships = [{ id: 1, name: 'Other', role: 3, archived: false }]
    eventsStore.current.data = BASE_EVENT

    const wrapper = await mountPage()

    expect(wrapper.find('[data-testid="event-edit-forbidden"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="stub-updated"]').exists()).toBe(false)
  })

  it('renders the form when the user hosts the event group (role 3 in memberships)', async () => {
    authStore.user = { role_name: 'Host' }
    groupsStore.memberships = [{ id: 9, name: 'Hosted', role: 3, archived: false }]
    eventsStore.current.data = BASE_EVENT

    const wrapper = await mountPage()

    const form = wrapper.findComponent(EventFormStub)
    expect(form.exists()).toBe(true)
    expect(form.props('eventId')).toBe(5)
    expect(form.props('initialEvent')).toEqual(BASE_EVENT)
    expect(form.props('isAdmin')).toBe(false)
  })

  it('renders the form for an Administrator regardless of hosted groups', async () => {
    authStore.user = { role_name: 'Administrator' }
    groupsStore.memberships = []
    eventsStore.current.data = BASE_EVENT

    const wrapper = await mountPage()

    expect(wrapper.findComponent(EventFormStub).props('isAdmin')).toBe(true)
    expect(wrapper.find('[data-testid="event-edit-forbidden"]').exists()).toBe(false)
  })

  // The store refreshes the event itself (updateEvent); reloading here would
  // swap the form for the placeholder.
  it('shows a success message and keeps the form when EventForm emits updated', async () => {
    eventsStore.current.data = BASE_EVENT
    const wrapper = await mountPage()

    await wrapper.find('[data-testid="stub-updated"]').trigger('click')

    expect(wrapper.find('[data-testid="event-edit-success"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="event-edit-success"]').text()).toBe('Event saved.')
    expect(eventsStore.fetchEvent).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(EventFormStub).exists()).toBe(true)
  })

  it('calls uploadEventImage with the emitted upload key', async () => {
    eventsStore.current.data = BASE_EVENT
    const wrapper = await mountPage()

    await wrapper.find('[data-testid="stub-upload-ok"]').trigger('click')

    expect(eventsStore.uploadEventImage).toHaveBeenCalledWith(5, 'key123')
    expect(wrapper.find('[data-testid="event-edit-image-success"]').exists()).toBe(true)
  })

  it('shows an image upload error message from TusImageUpload', async () => {
    eventsStore.current.data = BASE_EVENT
    const wrapper = await mountPage()

    await wrapper.find('[data-testid="stub-upload-fail"]').trigger('click')

    expect(wrapper.find('[data-testid="event-edit-image-error"]').text()).toBe('boom')
  })

  it('shows an image upload error message when uploadEventImage itself rejects', async () => {
    eventsStore.current.data = BASE_EVENT
    eventsStore.uploadEventImage = vi.fn().mockRejectedValue(new Error('server error'))
    const wrapper = await mountPage()

    await wrapper.find('[data-testid="stub-upload-ok"]').trigger('click')

    expect(wrapper.find('[data-testid="event-edit-image-error"]').exists()).toBe(true)
  })
  // edit.blade.php:30-42 - Details / Photos tabs above the panel. The page used
  // to render the form bare with Photos as a section below it, i.e. no tab
  // structure at all. develop's third tab (Event log) is gated on
  // `$audits && Administrator` and has no API endpoint yet, so it is absent
  // here by necessity rather than by choice.
  describe('tabs', () => {
    async function mountEditable() {
      authStore.user = { role_name: 'Administrator' }
      eventsStore.current.data = BASE_EVENT
      return await mountPage()
    }

    it('shows Details and Photos tabs, with Details active and Photos hidden', async () => {
      const wrapper = await mountEditable()

      expect(wrapper.find('[data-testid="event-edit-tab-details"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="event-edit-tab-photos"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="event-edit-tab-details"]').classes()).toContain('active')
      expect(wrapper.find('[data-testid="event-edit-pane-photos"]').attributes('style')).toContain('display: none')
    })

    // edit.blade.php:40 gates the Event log tab on Administrator. It fetches
    // lazily on first open - it is an admin-only panel most page loads never
    // show - so the endpoint must not be called just by landing on the page.
    it('hides the Event log tab from a non-administrator', async () => {
      authStore.user = { role_name: 'Host' }
      groupsStore.memberships = [{ id: 9, name: 'Hosted', role: 3, archived: false }]
      eventsStore.current.data = BASE_EVENT
      const wrapper = await mountPage()

      expect(wrapper.find('[data-testid="event-edit-tab-log"]').exists()).toBe(false)
    })

    it('shows the Event log tab for an administrator and fetches only on open', async () => {
      const wrapper = await mountEditable()

      expect(wrapper.find('[data-testid="event-edit-tab-log"]').exists()).toBe(true)
      expect(mockApi.event.audits).not.toHaveBeenCalled()

      await wrapper.find('[data-testid="event-edit-tab-log"]').trigger('click')
      await flushPromises()

      expect(mockApi.event.audits).toHaveBeenCalledWith(5)
      expect(wrapper.find('[data-testid="event-edit-pane-log"]').attributes('style') || '').not.toContain('display: none')
    })

    it('switches to the Photos pane on click', async () => {
      const wrapper = await mountEditable()

      await wrapper.find('[data-testid="event-edit-tab-photos"]').trigger('click')

      expect(wrapper.find('[data-testid="event-edit-pane-photos"]').attributes('style') || '').not.toContain('display: none')
      expect(wrapper.find('[data-testid="event-edit-pane-details"]').attributes('style')).toContain('display: none')
    })
  })


  // events/edit.blade.php lists the event's existing photos with a "Remove
  // file" link on each. The API has supported deletion all along
  // (DELETE /api/v2/events/{id}/images/{idxref}); nothing called it. The
  // fixtures are App\Http\Resources\Image's shape: {id, idxref, path}.
  describe('existing photos', () => {
    const WITH_IMAGES = { ...BASE_EVENT, images: [{ id: 501, idxref: 11, path: 'a.jpg' }, { id: 502, idxref: 12, path: 'b.jpg' }] }

    it('renders each existing photo with a remove control', async () => {
      eventsStore.fetchEvent = vi.fn().mockResolvedValue(WITH_IMAGES)
      eventsStore.current.data = WITH_IMAGES

      const wrapper = await mountPage()
      await flushPromises()

      expect(wrapper.findAll('[data-testid="event-edit-photo"]')).toHaveLength(2)
      expect(wrapper.find('[data-testid="event-edit-photo-remove-11"]').exists()).toBe(true)
    })

    it('shows each photo as its thumbnail linking to the full image, with a "Remove file" link, as legacy', async () => {
      eventsStore.fetchEvent = vi.fn().mockResolvedValue(WITH_IMAGES)
      eventsStore.current.data = WITH_IMAGES

      const wrapper = await mountPage()
      await flushPromises()

      const photo = wrapper.findAll('[data-testid="event-edit-photo"]')[0]
      expect(photo.find('img').attributes('src')).toMatch(/\/uploads\/thumbnail_a\.jpg$/)
      expect(photo.find('a').attributes('href')).toMatch(/\/uploads\/a\.jpg$/)
      expect(wrapper.find('[data-testid="event-edit-photo-remove-11"]').text()).toBe('Remove file')
    })

    it('uses the uploader in dropzone mode with the legacy text, labelled "Add images:"', async () => {
      eventsStore.fetchEvent = vi.fn().mockResolvedValue(WITH_IMAGES)
      eventsStore.current.data = WITH_IMAGES

      const wrapper = await mountPage()
      await flushPromises()

      const upload = wrapper.findComponent(TusImageUploadStub)
      expect(upload.props('dropzone')).toBe(true)
      expect(upload.props('message')).toBe('Add event images here')
      expect(upload.props('hint')).toBe('Choose an image for your event')
      expect(wrapper.find(`label[for="${upload.props('inputId')}"]`).text()).toBe('Add images:')
    })

    it('deletes the photo it was clicked on', async () => {
      eventsStore.fetchEvent = vi.fn().mockResolvedValue(WITH_IMAGES)
      eventsStore.current.data = WITH_IMAGES
      eventsStore.deleteEventImage = vi.fn().mockResolvedValue({})

      const wrapper = await mountPage()
      await flushPromises()

      await wrapper.find('[data-testid="event-edit-photo-remove-12"]').trigger('click')
      await flushPromises()

      expect(eventsStore.deleteEventImage).toHaveBeenCalledWith(5, 12)
    })

    it('shows an error when deletion fails', async () => {
      eventsStore.fetchEvent = vi.fn().mockResolvedValue(WITH_IMAGES)
      eventsStore.current.data = WITH_IMAGES
      eventsStore.deleteEventImage = vi.fn().mockRejectedValue(new Error('nope'))

      const wrapper = await mountPage()
      await flushPromises()

      await wrapper.find('[data-testid="event-edit-photo-remove-11"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="event-edit-image-error"]').exists()).toBe(true)
    })

    it('shows no photo grid when the event has none', async () => {
      const wrapper = await mountPage()
      await flushPromises()

      expect(wrapper.find('[data-testid="event-edit-photo"]').exists()).toBe(false)
    })
  })
})
