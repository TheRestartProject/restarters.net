import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import DeviceRow from '../../../app/components/devices/DeviceRow.vue'
import { useDevicesStore } from '../../../app/stores/devices.js'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

const BBadgeStub = { template: '<span v-bind="$attrs"><slot /></span>' }
const BButtonStub = { template: '<button v-bind="$attrs"><slot /></button>' }
// Same shape as DevicesSearchTable.spec.js's BModalStub - only renders its
// slot while open.
const BModalStub = {
  props: ['modelValue', 'title'],
  emits: ['hide'],
  template: '<div v-if="modelValue" :data-modal-title="title"><slot /></div>',
}
const DeviceFormStub = {
  props: ['eventId', 'device', 'powered'],
  emits: ['saved', 'cancel'],
  template: '<div data-testid="device-form-stub">{{ device && device.id }}</div>',
}

function device(overrides = {}) {
  return {
    id: 1,
    item_type: 'Toaster',
    category: { id: 10, name: 'devices.category_toasters', powered: true },
    brand: 'Acme',
    age: '3',
    short_problem: "Won't heat",
    repair_status: 'Fixed',
    spare_parts: 'No',
    ...overrides,
  }
}

function mountRow(props = {}) {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: { ...en, ...clientEn, devices: { ...en.devices, category_toasters: 'Toasters' } } },
  })

  return mount(DeviceRow, {
    props: { device: device(), eventId: 5, powered: true, ...props },
    global: {
      plugins: [i18n],
      stubs: { BBadge: BBadgeStub, BButton: BButtonStub, BModal: BModalStub, DeviceForm: DeviceFormStub },
    },
  })
}

describe('components/devices/DeviceRow', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('useNuxtApp', () => ({ $api: { device: {}, event: {} } }))
  })

  it('renders the device summary fields', () => {
    const wrapper = mountRow()

    expect(wrapper.find('[data-testid="event-device-1"]').text()).toContain('Toaster')
    expect(wrapper.find('[data-testid="event-device-1"]').text()).toContain('Toasters')
    expect(wrapper.find('[data-testid="event-device-1"]').text()).toContain('Acme')
    expect(wrapper.find('[data-testid="event-device-status-1"]').text()).toBe('Fixed')
  })

  // PR #775/#907: the reference is hidden until live has it.
  it('hides the reference even when one is set', () => {
    const wrapper = mountRow({ device: device({ reference: 'REP1234' }) })

    expect(wrapper.find('[data-testid="event-device-reference-1"]').exists()).toBe(false)
  })

  it('shows nothing where the reference would be when it is unset', () => {
    const wrapper = mountRow()

    expect(wrapper.find('[data-testid="event-device-reference-1"]').exists()).toBe(false)
  })

  it('hides the brand column when unpowered', () => {
    const wrapper = mountRow({ powered: false })
    expect(wrapper.find('[data-testid="event-device-1"]').text()).not.toContain('Acme')
  })

  describe('spare-parts tick semantics (legacy EventDeviceSummary.vue: tick only for parts that need sourcing)', () => {
    it('shows the tick for Manufacturer', () => {
      const wrapper = mountRow({ device: device({ spare_parts: 'Manufacturer' }) })
      expect(wrapper.find('[data-testid="event-device-spare-parts-1"]').exists()).toBe(true)
    })

    // develop's tick is `class="icon spare-parts-tick"`: the icon class keeps
    // it out of the 50px bordered table-thumbnail rule (.table td img:not(.icon)).
    it("renders live's tick icon, exempt from the thumbnail styling", () => {
      const wrapper = mountRow({ device: device({ spare_parts: 'Manufacturer' }) })
      const tick = wrapper.find('[data-testid="event-device-spare-parts-1"]')
      expect(tick.element.tagName).toBe('IMG')
      expect(tick.classes()).toContain('icon')
    })

    it('shows the tick for Third party', () => {
      const wrapper = mountRow({ device: device({ spare_parts: 'Third party' }) })
      expect(wrapper.find('[data-testid="event-device-spare-parts-1"]').exists()).toBe(true)
    })

    it('does not show the tick for "No" (not needed)', () => {
      const wrapper = mountRow({ device: device({ spare_parts: 'No' }) })
      expect(wrapper.find('[data-testid="event-device-spare-parts-1"]').exists()).toBe(false)
    })

    it('does not show the tick when unset', () => {
      const wrapper = mountRow({ device: device({ spare_parts: null }) })
      expect(wrapper.find('[data-testid="event-device-spare-parts-1"]').exists()).toBe(false)
    })
  })

  it('does not show the edit/delete column when canedit is false', () => {
    const wrapper = mountRow({ canedit: false })
    expect(wrapper.find('[data-testid="event-device-edit-1"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="event-device-delete-1"]').exists()).toBe(false)
  })

  it('swaps the row for DeviceForm when Edit is clicked, and back on saved/cancel', async () => {
    const wrapper = mountRow({ canedit: true })

    await wrapper.find('[data-testid="event-device-edit-1"]').trigger('click')
    expect(wrapper.find('[data-testid="device-form-stub"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="event-device-1"]').exists()).toBe(false)

    await wrapper.findComponent(DeviceFormStub).vm.$emit('cancel')
    expect(wrapper.find('[data-testid="device-form-stub"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="event-device-1"]').exists()).toBe(true)
  })

  // Gap fix (MEDIUM): legacy EventDeviceSummary.vue uses a modal confirm
  // dialog (ConfirmModal), not an inline row-replacement Yes/Cancel swap.
  it('requires a delete confirm-modal click before calling the store', async () => {
    const store = useDevicesStore()
    store.deleteDevice = vi.fn().mockResolvedValue()

    const wrapper = mountRow({ canedit: true })

    expect(wrapper.find('[data-modal-title]').exists()).toBe(false)
    await wrapper.find('[data-testid="event-device-delete-1"]').trigger('click')
    expect(store.deleteDevice).not.toHaveBeenCalled()
    expect(wrapper.find('[data-modal-title]').exists()).toBe(true)

    await wrapper.find('[data-testid="event-device-delete-confirm-1"]').trigger('click')
    await flushPromises()
    expect(store.deleteDevice).toHaveBeenCalledWith(5, 1)
    expect(wrapper.find('[data-modal-title]').exists()).toBe(false)
  })

  it('shows an error message when delete fails', async () => {
    const store = useDevicesStore()
    store.deleteDevice = vi.fn().mockRejectedValue({ status: 500 })

    const wrapper = mountRow({ canedit: true })
    await wrapper.find('[data-testid="event-device-delete-1"]').trigger('click')
    await wrapper.find('[data-testid="event-device-delete-confirm-1"]').trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain("Sorry, we couldn't delete that item")
  })
})

describe('components/devices/DeviceRow with items kept on the phone', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('useNuxtApp', () => ({ $api: { device: {}, event: {} } }))
  })

  it('shows nothing extra for an item that is on the site', () => {
    const wrapper = mountRow()

    expect(wrapper.find('[data-testid="device-sync-mark"]').exists()).toBe(false)
  })

  it.each([
    ['queued', 'Waiting to send'],
    ['sending', 'Sending…'],
    ['failed', 'Not sent'],
  ])('says "%s" in words after the item name, as part of the row', (sync, words) => {
    const wrapper = mountRow({ device: device({ id: -4, sync, sync_error: 'invalid' }) })
    const cell = wrapper.find('[data-testid="event-device--4"] td')

    expect(cell.text()).toMatch(new RegExp(`^Toaster\\s*${words}`))
    expect(wrapper.find('[data-testid="event-device-sync--4"]').text()).toContain(words)
  })

  it('gives the reason for a not-sent item on a second line', () => {
    const wrapper = mountRow({ device: device({ id: -4, sync: 'failed', sync_error: 'invalid' }) })

    expect(wrapper.find('[data-testid="device-sync-mark-reason"]').text()).toBe(
      "Something in this item isn't valid. Open it and check.",
    )
  })

  it.each(['queued', 'failed'])('keeps edit and delete on a %s row; editing opens the form', async (sync) => {
    const wrapper = mountRow({ canedit: true, device: device({ id: -4, sync }) })

    expect(wrapper.find('[data-testid="event-device-delete--4"]').exists()).toBe(true)
    await wrapper.find('[data-testid="event-device-edit--4"]').trigger('click')

    expect(wrapper.find('[data-testid="device-form-stub"]').exists()).toBe(true)
  })

  it('deleting a waiting row goes through the store with its local id', async () => {
    const store = useDevicesStore()
    store.deleteDevice = vi.fn().mockResolvedValue({})
    const wrapper = mountRow({ canedit: true, device: device({ id: -4, sync: 'queued' }) })

    await wrapper.find('[data-testid="event-device-delete--4"]').trigger('click')
    await wrapper.find('[data-testid="event-device-delete-confirm--4"]').trigger('click')
    await flushPromises()

    expect(store.deleteDevice).toHaveBeenCalledWith(5, -4)
  })
})
