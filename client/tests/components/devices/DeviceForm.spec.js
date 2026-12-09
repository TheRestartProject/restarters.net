import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import DeviceForm from '../../../app/components/devices/DeviceForm.vue'
import { useDevicesStore } from '../../../app/stores/devices.js'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

const BFormStub = { emits: ['submit'], template: '<form @submit.prevent="$emit(\'submit\', $event)"><slot /></form>' }
const BFormGroupStub = {
  props: ['label', 'labelFor', 'labelClass'],
  template: '<div><label v-if="label" :for="labelFor" :class="labelClass">{{ label }}</label><slot name="label" /><slot /></div>',
}
const BAlertStub = { template: '<div><slot /></div>' }
const BButtonStub = { template: '<button v-bind="$attrs"><slot /></button>' }
const DevicePhotosStub = {
  props: ['eventId', 'deviceId', 'images', 'readonly', 'pendingImages', 'label'],
  template: '<div data-testid="device-photos-stub" :data-readonly="readonly" />',
}
// Same shape as DevicesSearchTable.spec.js's BModalStub.
const BModalStub = {
  props: ['modelValue', 'title'],
  emits: ['hide'],
  template: '<div v-if="modelValue" :data-modal-title="title"><slot /></div>',
}

const GLOBAL_STUBS = {
  BForm: BFormStub,
  BFormGroup: BFormGroupStub,
  BAlert: BAlertStub,
  BButton: BButtonStub,
  BModal: BModalStub,
  DevicePhotos: DevicePhotosStub,
}

function seedMeta(store) {
  store.itemTypes.data = [
    { type: 'Blender', powered: true, idcategories: 30, categoryname: 'Kitchen' },
    { type: 'Sofa', powered: false, idcategories: 31, categoryname: 'Furniture' },
  ]
  store.itemTypes.loaded = true

  store.categories.data = [
    { id: 10, name: 'Toaster', powered: true, cluster: 1, cluster_name: 'Kitchen' },
    { id: 20, name: 'Bicycle', powered: false, cluster: 2, cluster_name: 'Outdoors' },
  ]
  store.categories.loaded = true

  store.clusterHeaders.data = [
    { id: 1, name: 'Kitchen' },
    { id: 2, name: 'Outdoors' },
  ]
  store.clusterHeaders.loaded = true

  store.brands.data = [{ id: 1, brand_name: 'Acme' }]
  store.brands.loaded = true

  store.options.data = {
    barriers: [{ id: 1, name: 'Spare parts not available' }],
    spare_parts: ['No', 'Manufacturer', 'Third party'],
    next_steps: ['More time needed', 'Professional help', 'Do it yourself'],
  }
  store.options.loaded = true
}

function mountForm(props = {}, options = {}) {
  // devices.title_repair/unknown_item_type/unknown_brand (gaps 7 and 13)
  // and devices.repair_outcome (control-substitution finding: the repair
  // status multiselect's placeholder) aren't in the checked-in
  // i18n/locales fixtures yet (they're regenerated from lang/en/devices.php
  // by `translations:export-client`, which this task deliberately doesn't
  // run) - overlay them here instead.
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: {
      en: {
        ...en,
        ...clientEn,
        devices: {
          ...en.devices,
          title_repair: 'REPAIR',
          unknown_item_type: "You're creating a new item type. Are you sure an existing item type is not suitable?",
          unknown_brand: "You're creating a new brand. Are you sure an existing brand is not suitable?",
          repair_outcome: 'Repair outcome?',
        },
      },
    },
  })

  return mount(DeviceForm, {
    props: { eventId: 5, powered: true, ...props },
    global: {
      plugins: [i18n],
      stubs: GLOBAL_STUBS,
    },
    ...options,
  })
}

// Category/status/next-steps/spare-parts/barrier are custom multiselect-
// style panels now (control-substitution finding), not native <select>s -
// click the control to open it, then mousedown the option (same pattern as
// TagMultiselect.spec.js's own single-select test: mousedown, not click, so
// the option's handler runs before any blur-close).
async function chooseOption(wrapper, testid, value) {
  await wrapper.find(`[data-testid="${testid}"]`).trigger('click')
  await wrapper.find(`[data-testid="${testid}-option-${value}"]`).trigger('mousedown')
}

describe('components/devices/DeviceForm', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('useNuxtApp', () => ({ $api: { device: {} } }))
    store = useDevicesStore()
    seedMeta(store)
  })

  // DeviceCategorySelect/DeviceType/DeviceModel/DeviceProblem/DeviceNotes
  // each carry an info popover; ours had none. Asserting the count rather
  // than mere presence, because four of the five rendering and one silently
  // missing would still look fine on screen. Five while the reference field
  // (the sixth) is hidden.
  it('shows an info popover on each of the five documented fields', () => {
    const wrapper = mountForm()

    expect(wrapper.findAll('[data-testid="field-info-toggle"]')).toHaveLength(5)
  })

  // The item-type help text differs by powered-ness: the examples are
  // appliances vs furniture/clothing.
  it('picks the item-type tooltip to match powered-ness', () => {
    const powered = mountForm({ powered: true })
    const unpowered = mountForm({ powered: false })

    expect(powered.findComponent({ name: 'FieldInfoPopover' }).props('content'))
      .toBe(en.devices.tooltip_type_powered)
    expect(unpowered.findComponent({ name: 'FieldInfoPopover' }).props('content'))
      .toBe(en.devices.tooltip_type_unpowered)
  })

  // DeviceBrand.vue/DeviceModel.vue prompt with "Brand (if known)" /
  // "Model (if known)". That "(if known)" is the only thing telling anyone
  // the fields are optional, so dropping it loses information rather than
  // just styling. Like develop, the placeholder is what people see; each
  // field keeps a <label> for screen readers.
  it('prompts that brand and model are optional', () => {
    const wrapper = mountForm()

    expect(wrapper.find('[data-testid="device-form-brand"]').attributes('placeholder'))
      .toBe(en.devices.brand_if_known)
    expect(wrapper.find('[data-testid="device-form-model"]').attributes('placeholder'))
      .toBe(en.devices.model_if_known)
  })

  it('requires a category before submitting', async () => {
    store.addDevice = vi.fn()
    const wrapper = mountForm()

    await wrapper.find('[data-testid="device-form"]').trigger('submit')

    expect(wrapper.find('[data-testid="device-form-category-error"]').exists()).toBe(true)
    expect(store.addDevice).not.toHaveBeenCalled()
  })

  it('submits the exact payload field names validateDeviceParams expects (create)', async () => {
    store.addDevice = vi.fn().mockResolvedValue({ device: { id: 42 } })
    const wrapper = mountForm()

    await wrapper.find('[data-testid="device-form-item-type"]').setValue('Toaster')
    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form-brand"]').setValue('Acme')
    await wrapper.find('[data-testid="device-form-model"]').setValue('9000')
    await wrapper.find('[data-testid="device-form-age"]').setValue('2')
    await wrapper.find('[data-testid="device-form-problem"]').setValue('Would not toast')
    await wrapper.find('[data-testid="device-form-notes"]').setValue('Needed a new element')
    await chooseOption(wrapper, 'device-form-status', 'Fixed')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(store.addDevice).toHaveBeenCalledWith(5, {
      category: 10,
      item_type: 'Toaster',
      brand: 'Acme',
      model: '9000',
      age: 2,
      estimate: 0,
      problem: 'Would not toast',
      notes: 'Needed a new element',
      repair_status: 'Fixed',
      // Empty optionals are OMITTED, not sent as null: the endpoint's
      // pre-existing validation ('brand' => 'string' etc., no nullable)
      // 422s on null values - the shape the legacy client always sent.
    })
  })

  // PR #775/#907 (device reference). Live doesn't have the field yet, so it
  // is hidden (SHOW_DEVICE_REFERENCE) until the rest of the client matches
  // live.
  it('hides the reference field', () => {
    const wrapper = mountForm()

    expect(wrapper.find('[data-testid="device-form-reference"]').exists()).toBe(false)
  })

  it('omits the reference when adding a device', async () => {
    store.addDevice = vi.fn().mockResolvedValue({ device: { id: 42 } })
    const wrapper = mountForm()

    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(Object.keys(store.addDevice.mock.calls[0][1])).not.toContain('reference')
  })

  it('loops addDevice once per unit of quantity', async () => {
    store.addDevice = vi.fn().mockResolvedValue({ device: { id: 1 } })
    const wrapper = mountForm()

    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form-quantity"]').setValue('3')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(store.addDevice).toHaveBeenCalledTimes(3)
  })

  it('emits saved after a successful create', async () => {
    store.addDevice = vi.fn().mockResolvedValue({ device: { id: 42 } })
    const wrapper = mountForm()

    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('saved')).toBeTruthy()
  })

  it('shows a generic error and does not emit saved when the store call fails', async () => {
    store.addDevice = vi.fn().mockRejectedValue({ status: 500 })
    const wrapper = mountForm()

    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="device-form-error"]').exists()).toBe(true)
    expect(wrapper.emitted('saved')).toBeFalsy()
  })

  it('emits cancel when Cancel is clicked', async () => {
    const wrapper = mountForm()
    await wrapper.find('[data-testid="device-form-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toBeTruthy()
  })

  describe('conditional repair-status fields', () => {
    it('shows next steps + spare parts for Repairable, hides barrier', async () => {
      const wrapper = mountForm()
      await chooseOption(wrapper, 'device-form-status', 'Repairable')

      expect(wrapper.find('[data-testid="device-form-next-steps"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="device-form-spare-parts"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="device-form-barrier"]').exists()).toBe(false)
    })

    it('shows only spare parts for Fixed', async () => {
      const wrapper = mountForm()
      await chooseOption(wrapper, 'device-form-status', 'Fixed')

      expect(wrapper.find('[data-testid="device-form-next-steps"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-spare-parts"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="device-form-barrier"]').exists()).toBe(false)
    })

    it('shows only barrier for End of life', async () => {
      const wrapper = mountForm()
      await chooseOption(wrapper, 'device-form-status', 'End of life')

      expect(wrapper.find('[data-testid="device-form-next-steps"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-spare-parts"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-barrier"]').exists()).toBe(true)
    })
  })

  describe('weight field visibility (EventDevice.vue: showWeight)', () => {
    it('is always shown for unpowered devices', async () => {
      const wrapper = mountForm({ powered: false })
      await chooseOption(wrapper, 'device-form-category', '20')
      expect(wrapper.find('[data-testid="device-form-weight"]').exists()).toBe(true)
    })

    it('is hidden for powered devices unless the misc category (46) is chosen', async () => {
      const wrapper = mountForm({ powered: true })
      await chooseOption(wrapper, 'device-form-category', '10')
      expect(wrapper.find('[data-testid="device-form-weight"]').exists()).toBe(false)

      await chooseOption(wrapper, 'device-form-category', '46')
      expect(wrapper.find('[data-testid="device-form-weight"]').exists()).toBe(true)
    })
  })

  describe('category suggestion (EXACT-match port)', () => {
    it('applies a matching cluster category suggestion as the user types the item type (add mode)', async () => {
      const wrapper = mountForm({ powered: true })
      await wrapper.find('[data-testid="device-form-item-type"]').setValue('Toaster')

      expect(wrapper.find('[data-testid="device-form-category"]').attributes('data-value')).toBe('10')
    })

    it('does not overwrite an existing category when editing', async () => {
      const wrapper = mountForm({
        powered: true,
        device: { id: 7, item_type: '', category: { id: 20, name: 'Bicycle', powered: false }, images: [] },
      })

      await wrapper.find('[data-testid="device-form-item-type"]').setValue('Toaster')

      // The category select stays on the device's original category (20),
      // not the "Toaster" suggestion (10), because editing.value is true
      // and form.category was already non-empty.
      expect(wrapper.find('[data-testid="device-form-category"]').attributes('data-value')).toBe('20')
    })
  })

  describe('edit mode', () => {
    function editDevice(overrides = {}) {
      return {
        id: 7,
        item_type: 'Kettle',
        category: { id: 10, name: 'Toaster', powered: true },
        brand: 'Acme',
        model: 'K1',
        age: 2,
        estimate: 0,
        problem: 'Broken',
        notes: 'Some notes',
        repair_status: 'Fixed',
        next_steps: null,
        spare_parts: 'No',
        barrier: null,
        images: [{ idxref: 1, path: 'a.jpg' }],
        ...overrides,
      }
    }

    it('prefills the form from the device prop', () => {
      const wrapper = mountForm({ device: editDevice() })

      expect(wrapper.find('[data-testid="device-form-item-type"]').element.value).toBe('Kettle')
      expect(wrapper.find('[data-testid="device-form-category"]').attributes('data-value')).toBe('10')
      expect(wrapper.find('[data-testid="device-form-brand"]').element.value).toBe('Acme')
      expect(wrapper.find('[data-testid="device-form-model"]').element.value).toBe('K1')
    })

    it('keeps an existing reference when saving, although the field is hidden', async () => {
      store.updateDevice = vi.fn().mockResolvedValue({ device: editDevice() })
      const wrapper = mountForm({ device: editDevice({ reference: 'REP1234' }) })

      await wrapper.find('[data-testid="device-form"]').trigger('submit')
      await wrapper.vm.$nextTick()

      expect(store.updateDevice).toHaveBeenCalledWith(5, 7, expect.objectContaining({ reference: 'REP1234' }))
    })

    it('shows DevicePhotos with the device id and existing images', () => {
      const wrapper = mountForm({ device: editDevice() })
      const photos = wrapper.findComponent(DevicePhotosStub)
      expect(photos.exists()).toBe(true)
      expect(photos.props('deviceId')).toBe(7)
      expect(photos.props('images')).toEqual([{ idxref: 1, path: 'a.jpg' }])
    })

    it('does not show quantity when editing', () => {
      const wrapper = mountForm({ device: editDevice() })
      expect(wrapper.find('[data-testid="device-form-quantity"]').exists()).toBe(false)
    })

    it('submits an update keyed by the device id, not addDevice', async () => {
      store.updateDevice = vi.fn().mockResolvedValue({ device: editDevice() })
      const wrapper = mountForm({ device: editDevice() })

      await wrapper.find('[data-testid="device-form"]').trigger('submit')
      await wrapper.vm.$nextTick()

      expect(store.updateDevice).toHaveBeenCalledWith(5, 7, expect.objectContaining({ category: 10, item_type: 'Kettle' }))
    })
  })

  describe('three-card layout (EventDevice.vue port, gap 7)', () => {
    it('renders the Item/Repair/Assessment cards, each with its own header', () => {
      const wrapper = mountForm()

      const item = wrapper.find('[data-testid="device-form-card-item"]')
      const repair = wrapper.find('[data-testid="device-form-card-repair"]')
      const assessment = wrapper.find('[data-testid="device-form-card-assessment"]')

      expect(item.exists()).toBe(true)
      expect(item.find('h3').text()).toBe('ITEM')
      expect(item.find('[data-testid="device-form-item-type"]').exists()).toBe(true)
      expect(item.find('[data-testid="device-form-brand"]').exists()).toBe(true)

      expect(repair.exists()).toBe(true)
      expect(repair.find('h3').text()).toBe('REPAIR')
      expect(repair.find('[data-testid="device-form-status"]').exists()).toBe(true)

      expect(assessment.exists()).toBe(true)
      expect(assessment.find('h3').text()).toBe('ASSESSMENT')
      expect(assessment.find('[data-testid="device-form-problem"]').exists()).toBe(true)
      expect(assessment.find('[data-testid="device-form-notes"]').exists()).toBe(true)
    })
  })

  // Neil (10 Nov): "can it be made to match more closely to live? e.g. the size and placement of the (i)
  // indicators looks odd. The quantity field is in a random place. I think the background colour is changed."
  describe('laid out as live', () => {
    const device = { id: 7, item_type: 'Kettle', category: { id: 10, name: 'Toaster', powered: true }, images: [] }

    it('is a teal panel while adding and a grey one while editing', () => {
      expect(mountForm().find('[data-testid="device-form"]').classes()).toContain('add-device')
      expect(mountForm({ device }).find('[data-testid="device-form"]').classes()).toContain('edit-device')
    })

    it('prompts with placeholders and keeps each label for screen readers', () => {
      const wrapper = mountForm()

      expect(wrapper.find('[data-testid="device-form-item-type"]').attributes('placeholder')).toBe(en.devices.item_type)
      const label = wrapper.find('label[for="device-form-item-type"]')
      expect(label.text()).toBe(en.devices.item_type)
      expect(label.classes()).toContain('visually-hidden')
    })

    it('names each dropdown for screen readers, as its label is hidden', async () => {
      const wrapper = mountForm()
      await chooseOption(wrapper, 'device-form-status', 'End of life')

      const names = {
        'device-form-category': en.devices.category,
        'device-form-status': en.devices.repair_status,
        'device-form-barrier': en.partials.choose_barriers,
      }
      for (const [testid, name] of Object.entries(names)) {
        const control = wrapper.find(`[data-testid="${testid}"]`)
        expect(control.attributes('role')).toBe('combobox')
        expect(control.attributes('aria-label')).toBe(name)
      }
    })

    it('puts each (i) in the column to the right of its own field', () => {
      const wrapper = mountForm()

      const toggles = wrapper.findAll('[data-testid="field-info-toggle"]')
      expect(toggles).toHaveLength(5)
      for (const toggle of toggles) {
        const row = toggle.element.closest('.device-select-row')
        expect(row).not.toBeNull()
        expect(row.querySelector('input, textarea, .multiselect__tags')).not.toBeNull()
      }
    })

    it('shows age on one row: label, box and hint', () => {
      const wrapper = mountForm()

      const row = wrapper.find('[data-testid="device-form-age"]').element.closest('.device-field-row')
      expect(row).not.toBeNull()
      expect(row.querySelector('label').textContent.trim()).toBe(en.devices.age)
      expect(row.textContent).toContain(en.devices.age_approx)
    })

    it('puts the quantity between Add item and Cancel', () => {
      const wrapper = mountForm()

      const order = [...wrapper.find('.device-form-buttons').element.children]
        .map((el) => el.dataset.testid)
        .filter(Boolean)
      expect(order).toEqual(['device-form-submit', 'device-form-quantity', 'device-form-cancel'])
    })

    it('starts with "What is it?" focused when adding, and not when editing', () => {
      const adding = mountForm({}, { attachTo: document.body })
      expect(document.activeElement).toBe(adding.find('[data-testid="device-form-item-type"]').element)
      adding.unmount()

      const editing = mountForm({ device }, { attachTo: document.body })
      expect(document.activeElement).not.toBe(editing.find('[data-testid="device-form-item-type"]').element)
      editing.unmount()
    })
  })

  // Neil (10 Nov), on clearing a dropdown: "You can deselect it now by clicking on it, but it's not clear
  // visually that you can do that."
  describe('taking a choice off', () => {
    it('labels the chosen repair status "remove", and only that option', async () => {
      const wrapper = mountForm()

      await chooseOption(wrapper, 'device-form-status', 'Fixed')
      await wrapper.find('[data-testid="device-form-status"]').trigger('click')

      const hints = wrapper.findAll('[data-testid="device-form-option-remove"]')
      expect(hints).toHaveLength(1)
      expect(hints[0].text()).toBe(en.partials.remove)
      expect(hints[0].element.closest('[data-testid="device-form-status-option-Fixed"]')).not.toBeNull()
    })

    it('does not offer to remove the category, which is required', async () => {
      const wrapper = mountForm()

      await chooseOption(wrapper, 'device-form-category', '10')
      await wrapper.find('[data-testid="device-form-category"]').trigger('click')

      expect(wrapper.find('[data-testid="device-form-category-option-10"]').classes()).toContain('multiselect__option--selected')
      expect(wrapper.find('[data-testid="device-form-option-remove"]').exists()).toBe(false)
    })
  })

  describe('unknown item-type/brand warning (gap 33)', () => {
    it('warns when the typed item type matches no suggestion', async () => {
      const wrapper = mountForm()
      expect(wrapper.find('[data-testid="device-form-item-type-warning"]').exists()).toBe(false)

      await wrapper.find('[data-testid="device-form-item-type"]').setValue('Not A Real Type')
      expect(wrapper.find('[data-testid="device-form-item-type-warning"]').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-item-type"]').setValue('Blender')
      expect(wrapper.find('[data-testid="device-form-item-type-warning"]').exists()).toBe(false)
    })

    it('warns when the typed brand matches no suggestion', async () => {
      const wrapper = mountForm()
      expect(wrapper.find('[data-testid="device-form-brand-warning"]').exists()).toBe(false)

      await wrapper.find('[data-testid="device-form-brand"]').setValue('Not A Real Brand')
      expect(wrapper.find('[data-testid="device-form-brand-warning"]').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-brand"]').setValue('Acme')
      expect(wrapper.find('[data-testid="device-form-brand-warning"]').exists()).toBe(false)
    })

    it('does not warn when editing and the field still matches the device`s saved value', () => {
      const wrapper = mountForm({
        device: { id: 7, item_type: 'A Legacy Free-Text Type', brand: 'A Legacy Free-Text Brand', category: { id: 10 }, images: [] },
      })

      expect(wrapper.find('[data-testid="device-form-item-type-warning"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-brand-warning"]').exists()).toBe(false)
    })
  })

  // Gap fix (control-substitution finding): DeviceCategorySelect.vue/
  // DeviceRepairStatus.vue/DeviceType.vue/DeviceBrand.vue's vue-multiselect/
  // vue-typeahead-bootstrap controls, ported as bespoke panels (not native
  // <select>/<datalist>) - see DeviceForm.vue's own doc comment.
  describe('multiselect-style category/status panels and item-type/brand suggestions', () => {
    it('category is closed by default and opens a grouped panel on click', async () => {
      const wrapper = mountForm()

      expect(wrapper.find('[data-testid="device-form-category-option-10"]').exists()).toBe(false)

      await wrapper.find('[data-testid="device-form-category"]').trigger('click')

      // Grouped under the cluster header text, not a flat list - the group
      // heading renders as its own (unclickable) option.
      const panel = wrapper.find('.multiselect__content-wrapper')
      expect(panel.text()).toContain('Kitchen')
      expect(wrapper.find('[data-testid="device-form-category-option-10"]').exists()).toBe(true)
    })

    it('choosing a category option closes the panel and updates the selected label', async () => {
      const wrapper = mountForm()

      await chooseOption(wrapper, 'device-form-category', '10')

      expect(wrapper.find('[data-testid="device-form-category-option-10"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-category"]').text()).toBe('Toaster')
    })

    it('opening the category panel yourself clears the auto-suggestion highlight (DeviceCategorySelect.vue: @open)', async () => {
      const wrapper = mountForm({ powered: true })
      await wrapper.find('[data-testid="device-form-item-type"]').setValue('Toaster')
      expect(wrapper.find('.suggested').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-category"]').trigger('click')
      expect(wrapper.find('.suggested').exists()).toBe(false)
    })

    it('repair status opens a flat options panel and closes it once chosen', async () => {
      const wrapper = mountForm()

      await wrapper.find('[data-testid="device-form-status"]').trigger('click')
      expect(wrapper.find('[data-testid="device-form-status-option-Repairable"]').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-status-option-Repairable"]').trigger('mousedown')
      expect(wrapper.find('[data-testid="device-form-status"]').text()).toBe('Repairable')
      expect(wrapper.find('[data-testid="device-form-status-option-Repairable"]').exists()).toBe(false)
    })

    // Neil's testing: a wrong choice could not be undone.  Choosing the selected option again clears it.
    it('choosing the selected repair status or barrier again clears it', async () => {
      const wrapper = mountForm()

      await chooseOption(wrapper, 'device-form-status', 'End of life')
      expect(wrapper.find('[data-testid="device-form-status"]').text()).toBe('End-of-life')

      const barrier = wrapper.find('[data-testid="device-form-barrier"]')
      await barrier.trigger('click')
      const option = wrapper.find('[data-testid^="device-form-barrier-option-"]')
      const value = option.attributes('data-testid').replace('device-form-barrier-option-', '')
      await option.trigger('mousedown')
      expect(wrapper.find('[data-testid="device-form-barrier"]').text()).not.toBe('')

      await chooseOption(wrapper, 'device-form-barrier', value)
      expect(wrapper.find('[data-testid="device-form-barrier"]').text()).not.toContain(option.text())

      await chooseOption(wrapper, 'device-form-status', 'End of life')
      expect(wrapper.find('[data-testid="device-form-status"]').text()).not.toBe('End-of-life')
      expect(wrapper.find('[data-testid="device-form-barrier"]').exists()).toBe(false)
    })

    it('item type shows a filtered suggestion list as you type, and clicking one fills the field', async () => {
      const wrapper = mountForm({ powered: true })

      await wrapper.find('[data-testid="device-form-item-type"]').trigger('focus')
      await wrapper.find('[data-testid="device-form-item-type"]').setValue('Blen')

      expect(wrapper.find('[data-testid="device-form-item-type-option-Blender"]').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-item-type-option-Blender"]').trigger('mousedown')

      expect(wrapper.find('[data-testid="device-form-item-type"]').element.value).toBe('Blender')
      expect(wrapper.find('[data-testid="device-form-item-type-option-Blender"]').exists()).toBe(false)
    })

    it('brand shows a filtered suggestion list as you type, and clicking one fills the field', async () => {
      const wrapper = mountForm()

      await wrapper.find('[data-testid="device-form-brand"]').trigger('focus')
      await wrapper.find('[data-testid="device-form-brand"]').setValue('Ac')

      expect(wrapper.find('[data-testid="device-form-brand-option-Acme"]').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-brand-option-Acme"]').trigger('mousedown')

      expect(wrapper.find('[data-testid="device-form-brand"]').element.value).toBe('Acme')
    })

    // Neil's testing: "Sometimes I can get the list of item suggestions to stop working."  The list opened on focus
    // only, so anything that closed it while the field kept focus (choosing a suggestion, Escape, opening another
    // panel) left it shut however much was typed afterwards.
    describe.each([
      ['item-type', 'Blen', 'Blender'],
      ['brand', 'Ac', 'Acme'],
    ])('%s suggestions keep coming while the field has focus', (field, typed, suggestion) => {
      const input = (wrapper) => wrapper.find(`[data-testid="device-form-${field}"]`)
      const option = (wrapper) => wrapper.find(`[data-testid="device-form-${field}-option-${suggestion}"]`)

      it('reappear when you edit the text after choosing a suggestion', async () => {
        const wrapper = mountForm({ powered: true })
        await input(wrapper).trigger('focus')
        await input(wrapper).setValue(typed)
        await option(wrapper).trigger('mousedown')
        expect(option(wrapper).exists()).toBe(false)

        await input(wrapper).setValue(typed)
        expect(option(wrapper).exists()).toBe(true)
      })

      it('reappear when you type after pressing Escape', async () => {
        const wrapper = mountForm({ powered: true })
        await input(wrapper).trigger('focus')
        await input(wrapper).setValue(typed)
        await input(wrapper).trigger('keydown', { key: 'Escape' })
        expect(option(wrapper).exists()).toBe(false)

        await input(wrapper).setValue(typed.slice(0, -1))
        await input(wrapper).setValue(typed)
        expect(option(wrapper).exists()).toBe(true)
      })

      it('reappear when you click into the field you are already in', async () => {
        const wrapper = mountForm({ powered: true })
        await input(wrapper).trigger('focus')
        await input(wrapper).setValue(typed)
        await option(wrapper).trigger('mousedown')
        await input(wrapper).setValue(typed)
        await input(wrapper).trigger('keydown', { key: 'Escape' })
        expect(option(wrapper).exists()).toBe(false)

        await input(wrapper).trigger('click')
        expect(option(wrapper).exists()).toBe(true)
      })

      it('reappear when you type after another panel was opened without leaving the field', async () => {
        const wrapper = mountForm({ powered: true })
        await input(wrapper).trigger('focus')
        await input(wrapper).setValue(typed)
        await wrapper.find('[data-testid="device-form-category"]').trigger('click')
        expect(option(wrapper).exists()).toBe(false)

        await input(wrapper).setValue(typed)
        expect(option(wrapper).exists()).toBe(true)
      })
    })

    // vue-typeahead-bootstrap (DeviceType.vue, `:minMatchingChars="1"
    // :maxMatches="5"`): nothing until typed, then a stable sort by match
    // position, capped at 5.
    it('orders item type suggestions by where the match starts, as live does', async () => {
      store.itemTypes.data = [
        'Ceramic kettle', 'Electric Kettle', 'George Home Fast Boil Kettle', 'Iron with kettle', 'KETTLE LEAD', 'Kettle', 'Toaster',
      ].map((type) => ({ type, powered: true }))
      const wrapper = mountForm({ powered: true })
      const input = wrapper.find('[data-testid="device-form-item-type"]')

      await input.trigger('focus')
      expect(wrapper.find('[data-testid="device-form-item-type-suggestions"]').exists()).toBe(false)

      await input.setValue('kettle')
      const shown = wrapper.findAll('[data-testid^="device-form-item-type-option-"]').map((o) => o.text())

      expect(shown).toEqual(['KETTLE LEAD', 'Kettle', 'Ceramic kettle', 'Electric Kettle', 'Iron with kettle'])
    })

    // Live's typeahead shows what you typed in bold in each suggestion.
    it('shows the typed text in bold in each suggestion', async () => {
      store.itemTypes.data = ['Smeg Kettle', 'Kettle base'].map((type) => ({ type, powered: true }))
      const wrapper = mountForm({ powered: true })
      const input = wrapper.find('[data-testid="device-form-item-type"]')

      await input.trigger('focus')
      await input.setValue('kettle')

      const option = wrapper.find('[data-testid="device-form-item-type-option-Smeg Kettle"]')
      expect(option.text()).toBe('Smeg Kettle')
      expect(option.findAll('strong').map((b) => b.text())).toEqual(['Kettle'])
      expect(wrapper.find('[data-testid="device-form-item-type-option-Kettle base"] strong').text()).toBe('Kettle')
    })

    it('bolds typed text holding brackets or dots as it is', async () => {
      store.itemTypes.data = ['Hi-Fi (stereo) amp'].map((type) => ({ type, powered: true }))
      const wrapper = mountForm({ powered: true })
      const input = wrapper.find('[data-testid="device-form-item-type"]')

      await input.trigger('focus')
      await input.setValue('(STEREO)')

      const option = wrapper.find('[data-testid="device-form-item-type-option-Hi-Fi (stereo) amp"]')
      expect(option.text()).toBe('Hi-Fi (stereo) amp')
      expect(option.findAll('strong').map((b) => b.text())).toEqual(['(stereo)'])
    })
  })

  // DeviceCategorySelect.vue: only the device's own powered/unpowered
  // categories, with that type's misc offered once as "None of the above".
  describe('category options', () => {
    beforeEach(() => {
      store.categories.data = [
        { id: 10, name: 'Toaster', powered: true, cluster: 1, cluster_name: 'Kitchen' },
        { id: 46, name: 'Misc', powered: true, cluster: 1, cluster_name: 'Kitchen' },
        { id: 20, name: 'Bicycle', powered: false, cluster: 2, cluster_name: 'Outdoors' },
        { id: 50, name: 'Misc', powered: false, cluster: 2, cluster_name: 'Outdoors' },
      ]
    })

    function shownOptions(wrapper) {
      return wrapper.findAll('[data-testid^="device-form-category-option-"]').map((o) => o.attributes('data-testid').replace('device-form-category-option-', ''))
    }

    it('offers only powered categories, then powered misc as "None of the above", for a powered item', async () => {
      const wrapper = mountForm({ powered: true })
      await wrapper.find('[data-testid="device-form-category"]').trigger('click')

      expect(shownOptions(wrapper)).toEqual(['10', '46'])
      expect(wrapper.find('[data-testid="device-form-category-option-46"]').text()).toBe(en.partials.category_none)
    })

    it('offers only unpowered categories, then unpowered misc, for an unpowered item', async () => {
      const wrapper = mountForm({ powered: false })
      await wrapper.find('[data-testid="device-form-category"]').trigger('click')

      expect(shownOptions(wrapper)).toEqual(['20', '50'])
    })
  })

  // Gap fix (HIGH): components/fixometer/DevicesSearchTable.vue's row-
  // details panel reuses this exact form - readonly for non-admins, or
  // editable with an inline delete for admins - via these three props
  // (EventDevice.vue's own `disabled`/`deleteButton`/`cancelButton`).
  describe('readonly/deleteButton/cancelButton (gap 2/3)', () => {
    function editDevice(overrides = {}) {
      return {
        id: 7,
        item_type: 'Kettle',
        category: { id: 10, name: 'Toaster', powered: true },
        brand: 'Acme',
        model: 'K1',
        age: 2,
        estimate: 0,
        problem: 'Broken',
        notes: 'Some notes',
        repair_status: 'Fixed',
        images: [],
        ...overrides,
      }
    }

    it('disables every field and hides the button row entirely when readonly', () => {
      const wrapper = mountForm({ device: editDevice(), readonly: true })

      for (const testid of ['device-form-item-type', 'device-form-category', 'device-form-brand', 'device-form-model', 'device-form-age', 'device-form-status']) {
        expect(wrapper.find(`[data-testid="${testid}"]`).attributes('disabled')).toBeDefined()
      }
      expect(wrapper.find('[data-testid="device-photos-stub"]').attributes('data-readonly')).toBe('true')
      expect(wrapper.find('[data-testid="device-form-submit"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-cancel"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-form-delete"]').exists()).toBe(false)
    })

    it('hides the Cancel button when cancelButton is false, but keeps Save', () => {
      const wrapper = mountForm({ device: editDevice(), cancelButton: false })

      expect(wrapper.find('[data-testid="device-form-submit"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="device-form-cancel"]').exists()).toBe(false)
    })

    it('shows an inline Delete button behind its own confirm modal when deleteButton is true', async () => {
      const store = useDevicesStore()
      store.deleteDevice = vi.fn().mockResolvedValue()

      const wrapper = mountForm({ device: editDevice(), deleteButton: true, cancelButton: false })

      expect(wrapper.find('[data-modal-title]').exists()).toBe(false)
      await wrapper.find('[data-testid="device-form-delete"]').trigger('click')
      expect(store.deleteDevice).not.toHaveBeenCalled()
      expect(wrapper.find('[data-modal-title]').exists()).toBe(true)

      await wrapper.find('[data-testid="device-form-delete-confirm"]').trigger('click')
      await wrapper.vm.$nextTick()

      expect(store.deleteDevice).toHaveBeenCalledWith(5, 7)
      expect(wrapper.emitted('deleted')).toBeTruthy()
    })

    it('shows a generic error and does not emit deleted when the delete call fails', async () => {
      const store = useDevicesStore()
      store.deleteDevice = vi.fn().mockRejectedValue({ status: 500 })

      const wrapper = mountForm({ device: editDevice(), deleteButton: true })

      await wrapper.find('[data-testid="device-form-delete"]').trigger('click')
      await wrapper.find('[data-testid="device-form-delete-confirm"]').trigger('click')
      await wrapper.vm.$nextTick()

      expect(wrapper.find('[data-testid="device-form-error"]').exists()).toBe(true)
      expect(wrapper.emitted('deleted')).toBeFalsy()
    })

    it('does not call the store when the delete confirm is cancelled', async () => {
      const store = useDevicesStore()
      store.deleteDevice = vi.fn().mockResolvedValue()

      const wrapper = mountForm({ device: editDevice(), deleteButton: true })

      await wrapper.find('[data-testid="device-form-delete"]').trigger('click')
      await wrapper.find('[data-testid="device-form-delete-cancel"]').trigger('click')

      expect(store.deleteDevice).not.toHaveBeenCalled()
      expect(wrapper.find('[data-modal-title]').exists()).toBe(false)
    })
  })
})

describe('components/devices/DeviceForm with the offline layer', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('useNuxtApp', () => ({ $api: { device: {} } }))
    store = useDevicesStore()
    seedMeta(store)
  })

  it('tells the store a form is open while it is mounted, so a refresh waits', async () => {
    store.formOpened = vi.fn()
    store.formClosed = vi.fn()

    const wrapper = mountForm()
    expect(store.formOpened).toHaveBeenCalledWith(5)
    expect(store.formClosed).not.toHaveBeenCalled()

    wrapper.unmount()
    expect(store.formClosed).toHaveBeenCalledWith(5)
  })

  it('a refresh asked for while the form is open runs when it closes', async () => {
    store.refreshEvent = vi.fn().mockResolvedValue()
    const wrapper = mountForm()
    store.refreshWaiting[5] = true

    wrapper.unmount()
    await Promise.resolve()

    expect(store.refreshEvent).toHaveBeenCalledWith(5)
  })

  it('a save kept for later behaves as any save: the form reports it saved', async () => {
    store.addDevice = vi.fn().mockResolvedValue({ device: { id: -3, sync: 'queued' }, stats: null, queued: true })
    const wrapper = mountForm()

    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('saved')[0][0]).toMatchObject({ id: -3 })
    expect(wrapper.find('[data-testid="device-form-error"]').exists()).toBe(false)
  })

  it('with a quantity above 1 every create that is kept for later counts as saved', async () => {
    store.addDevice = vi
      .fn()
      .mockResolvedValueOnce({ device: { id: -1 }, stats: null, queued: true })
      .mockResolvedValueOnce({ device: { id: 101 }, stats: {} })
      .mockResolvedValueOnce({ device: { id: -3 }, stats: null, queued: true })
    const wrapper = mountForm()

    await chooseOption(wrapper, 'device-form-category', '10')
    await wrapper.find('[data-testid="device-form-quantity"]').setValue('3')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(store.addDevice).toHaveBeenCalledTimes(3)
    expect(wrapper.emitted('saved')).toHaveLength(1)
    expect(wrapper.find('[data-testid="device-form-error"]').exists()).toBe(false)
  })

  it('a refused save shows the form error and keeps what was typed', async () => {
    store.updateDevice = vi.fn().mockRejectedValue({ status: 422 })
    const wrapper = mountForm({ device: { id: -3, item_type: 'Kettle', category: { id: 10 }, images: [], sync: 'failed' } })

    await wrapper.find('[data-testid="device-form-brand"]').setValue('Typed brand')
    await wrapper.find('[data-testid="device-form"]').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="device-form-error"]').exists()).toBe(true)
    expect(wrapper.emitted('saved')).toBeFalsy()
    expect(wrapper.find('[data-testid="device-form-brand"]').element.value).toBe('Typed brand')
  })

  it('gives the photos the item\'s waiting photos and a name', () => {
    const wrapper = mountForm({
      device: { id: -3, item_type: 'Laptop', brand: 'Acer', category: { id: 10 }, images: [], pending_images: [{ photoId: 'p1', state: 'queued' }] },
    })

    const photos = wrapper.findComponent(DevicePhotosStub)
    expect(photos.props('pendingImages')).toEqual([{ photoId: 'p1', state: 'queued' }])
    expect(photos.props('label')).toBe('Laptop, Acer')
  })
})
