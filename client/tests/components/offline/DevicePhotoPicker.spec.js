import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DevicePhotoPicker from '../../../app/components/offline/DevicePhotoPicker.vue'
import { setOffline } from '../../../app/offline/runtime.js'
import { PhotoNotKeptError, PhotoTooBigError } from '../../../app/offline/photos.js'
import { useDevicesStore } from '../../../app/stores/devices.js'
import { deferred } from '../../offline/syncHarness.js'
import { makeI18n } from './helpers.js'

const TAKE = '[data-testid="device-photo-take"]'
const CHOOSE = '[data-testid="device-photo-choose"]'

let urls
let revoked

function mountPicker(props = {}, locale = 'en') {
  return mount(DevicePhotoPicker, {
    props: { eventId: 5, deviceId: 7, serverCount: 0, pending: [], label: 'Laptop, Acer', ...props },
    global: { plugins: [makeI18n(locale)] },
  })
}

// A phone's file input: the chosen file is in `files`, and clearing `value` is recorded.
async function pick(wrapper, selector, file = new File(['x'], 'a.jpg', { type: 'image/jpeg' })) {
  const input = wrapper.find(selector).element
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  const resets = []
  Object.defineProperty(input, 'value', { configurable: true, get: () => '', set: (v) => {
      resets.push(v)
    },
  })
  await wrapper.find(selector).trigger('change')
  await flushPromises()

  return { file, resets }
}

describe('components/offline/DevicePhotoPicker', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('useNuxtApp', () => ({ $api: { device: {}, event: {} } }))
    store = useDevicesStore()
    store.addDevicePhoto = vi.fn().mockResolvedValue({ queued: true })
    urls = 0
    revoked = []
    setOffline({ photos: { url: vi.fn(async (id) => `blob:thumb-${id}-${urls++}`) } })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => revoked.push(u))
  })

  afterEach(() => {
    setOffline(null)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('the two buttons', () => {
    it('a refused photo says it was not sent and why, not that it is waiting', async () => {
    const wrapper = mountPicker({ pending: [{ photoId: 'p1', state: 'failed', code: 'photo_refused' }] })
    await flushPromises()

    expect(wrapper.text()).toContain('Not sent')
    expect(wrapper.text()).toContain('The photo is too big or not a picture.')
    expect(wrapper.text()).not.toContain('Waiting to send')
  })

  it('"Take a photo" is a visible label for a hidden camera input with exactly image/*', () => {
      const wrapper = mountPicker()
      const label = wrapper.find('[data-testid="device-photo-take-label"]')
      const input = wrapper.find(TAKE)

      expect(label.element.tagName).toBe('LABEL')
      expect(label.text()).toBe('Take a photo')
      expect(label.element.contains(input.element)).toBe(true)
      expect(input.attributes()).toMatchObject({ type: 'file', accept: 'image/*', capture: 'environment' })
      expect(input.classes()).toContain('visually-hidden')
    })

    it('"Choose a photo" is a visible label for a hidden file input with exactly image/* and no capture', () => {
      const wrapper = mountPicker()
      const label = wrapper.find('[data-testid="device-photo-choose-label"]')
      const input = wrapper.find(CHOOSE)

      expect(label.text()).toBe('Choose a photo')
      expect(label.element.contains(input.element)).toBe(true)
      expect(input.attributes('accept')).toBe('image/*')
      expect(input.attributes('capture')).toBeUndefined()
      expect(input.classes()).toContain('visually-hidden')
    })

    it.each([TAKE, CHOOSE])('a photo from %s goes to the store for this item', async (selector) => {
      const wrapper = mountPicker()
      const { file } = await pick(wrapper, selector)

      expect(store.addDevicePhoto).toHaveBeenCalledWith(5, 7, file)
    })

    it('empties the input after each pick so the same photo can be picked twice', async () => {
      const wrapper = mountPicker()
      const file = new File(['x'], 'same.jpg', { type: 'image/jpeg' })

      const first = await pick(wrapper, CHOOSE, file)
      const second = await pick(wrapper, CHOOSE, file)

      expect(first.resets).toEqual([''])
      expect(second.resets).toEqual([''])
      expect(store.addDevicePhoto).toHaveBeenCalledTimes(2)
    })

    it('ignores a pick with no file (the person backed out)', async () => {
      const wrapper = mountPicker()
      const input = wrapper.find(CHOOSE).element
      Object.defineProperty(input, 'files', { configurable: true, value: [] })
      await wrapper.find(CHOOSE).trigger('change')

      expect(store.addDevicePhoto).not.toHaveBeenCalled()
    })
  })

  describe('the count and the limit', () => {
    it('counts the site\'s photos plus the waiting ones', () => {
      const wrapper = mountPicker({ serverCount: 2, pending: [{ photoId: 'a', state: 'queued' }] })

      expect(wrapper.find('[data-testid="device-photo-count"]').text()).toBe('3 of 5 photos')
      expect(wrapper.find('[data-testid="device-photo-limit"]').exists()).toBe(false)
      expect(wrapper.find(TAKE).attributes('disabled')).toBeUndefined()
    })

    it('at 5 the buttons are disabled and the limit sentence shows', () => {
      const wrapper = mountPicker({
        serverCount: 3,
        pending: [{ photoId: 'a', state: 'queued' }, { photoId: 'b', state: 'sending' }],
      })

      expect(wrapper.find('[data-testid="device-photo-count"]').text()).toBe('5 of 5 photos')
      expect(wrapper.find('[data-testid="device-photo-limit"]').text()).toBe('You can add up to 5 photos.')
      expect(wrapper.find(TAKE).attributes('disabled')).toBeDefined()
      expect(wrapper.find(CHOOSE).attributes('disabled')).toBeDefined()
    })

    it('does not add a sixth even if an input fires', async () => {
      const wrapper = mountPicker({ serverCount: 5 })
      await pick(wrapper, CHOOSE)

      expect(store.addDevicePhoto).not.toHaveBeenCalled()
    })
  })

  describe('while the photo is being shrunk and kept', () => {
    it('says "Preparing photo…" with both buttons disabled, then goes', async () => {
      const gate = deferred()
      store.addDevicePhoto = vi.fn(() => gate.promise)
      const wrapper = mountPicker()

      await pick(wrapper, TAKE)
      expect(wrapper.find('[data-testid="device-photo-preparing"]').text()).toBe('Preparing photo…')
      expect(wrapper.find(TAKE).attributes('disabled')).toBeDefined()
      expect(wrapper.find(CHOOSE).attributes('disabled')).toBeDefined()

      gate.resolve({ queued: true })
      await flushPromises()

      expect(wrapper.find('[data-testid="device-photo-preparing"]').exists()).toBe(false)
      expect(wrapper.find(TAKE).attributes('disabled')).toBeUndefined()
    })
  })

  describe('a photo that could not be kept', () => {
    it.each([
      ['PhotoNotKeptError', () => new PhotoNotKeptError('space')],
      ['PhotoTooBigError', () => new PhotoTooBigError()],
    ])('%s says so in place, with the item name, and does not record it again', async (_, make) => {
      store.addDevicePhoto = vi.fn().mockRejectedValue(make())
      const wrapper = mountPicker()

      await pick(wrapper, CHOOSE)

      expect(wrapper.find('[data-testid="device-photo-not-kept"]').text()).toBe(
        'Photo for Laptop, Acer could not be kept on this phone. Add it again when you have signal.',
      )
      expect(wrapper.find('[data-testid="device-photo-not-kept"]').attributes('role')).toBe('alert')
      // Recording belongs to the layer (once, where the photo is refused): the screen only says it.
      expect(store.addDevicePhoto).toHaveBeenCalledTimes(1)
      expect(wrapper.find(CHOOSE).attributes('disabled')).toBeUndefined()
    })

    it('uses "Item" when the item has no name yet', async () => {
      store.addDevicePhoto = vi.fn().mockRejectedValue(new PhotoNotKeptError('decode'))
      const wrapper = mountPicker({ label: '' })

      await pick(wrapper, CHOOSE)

      expect(wrapper.find('[data-testid="device-photo-not-kept"]').text()).toContain('Photo for Item could not')
    })

    it('goes away on the next pick', async () => {
      store.addDevicePhoto = vi.fn().mockRejectedValueOnce(new PhotoNotKeptError('space')).mockResolvedValue({ queued: true })
      const wrapper = mountPicker()

      await pick(wrapper, CHOOSE)
      await pick(wrapper, CHOOSE)

      expect(wrapper.find('[data-testid="device-photo-not-kept"]').exists()).toBe(false)
    })

    it('any other failure gets the ordinary upload message, not the "kept" one', async () => {
      store.addDevicePhoto = vi.fn().mockRejectedValue(new Error('boom'))
      const wrapper = mountPicker()

      await pick(wrapper, CHOOSE)

      expect(wrapper.find('[data-testid="device-photo-not-kept"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="device-photo-failed"]').text()).toBe("Sorry, we couldn't upload that photo. Please try again.")
    })
  })

  describe('waiting photos', () => {
    it('show a thumbnail with "Waiting to send" or "Sending…" under it', async () => {
      const wrapper = mountPicker({ pending: [{ photoId: 'a', state: 'queued' }, { photoId: 'b', state: 'sending' }] })
      await flushPromises()

      const items = wrapper.findAll('[data-testid="device-photo-pending"]')
      expect(items).toHaveLength(2)
      expect(items[0].find('img').attributes('src')).toMatch(/^blob:thumb-a/)
      expect(items[0].find('[data-testid="device-photo-pending-state"]').text()).toBe('Waiting to send')
      expect(items[1].find('[data-testid="device-photo-pending-state"]').text()).toBe('Sending…')
    })

    it('have a remove button, disabled while sending, that asks the parent to remove that photo', async () => {
      const wrapper = mountPicker({ pending: [{ photoId: 'a', state: 'queued' }, { photoId: 'b', state: 'sending' }] })
      await flushPromises()
      const buttons = wrapper.findAll('[data-testid="device-photo-pending-remove"]')

      expect(buttons[0].attributes('aria-label')).toBe('Remove photo')
      expect(buttons[0].attributes('disabled')).toBeUndefined()
      expect(buttons[1].attributes('disabled')).toBeDefined()

      await buttons[0].trigger('click')
      expect(wrapper.emitted('remove')[0][0]).toEqual({ photoId: 'a', state: 'queued' })
    })

    it('revoke each thumbnail when its photo goes, and the rest when the component does', async () => {
      const wrapper = mountPicker({ pending: [{ photoId: 'a', state: 'queued' }, { photoId: 'b', state: 'queued' }] })
      await flushPromises()
      const [a, b] = wrapper.findAll('img').map((img) => img.attributes('src'))

      await wrapper.setProps({ pending: [{ photoId: 'b', state: 'sending' }] })
      expect(revoked).toEqual([a])
      expect(wrapper.findAll('img')).toHaveLength(1)

      wrapper.unmount()
      expect(revoked).toEqual([a, b])
    })

    it('a thumbnail that arrives after its photo went (or the component did) is revoked at once', async () => {
      const late = deferred()
      setOffline({ photos: { url: vi.fn(() => late.promise) } })
      const wrapper = mountPicker({ pending: [{ photoId: 'a', state: 'queued' }] })
      await wrapper.setProps({ pending: [] })

      late.resolve('blob:late')
      await flushPromises()

      expect(revoked).toEqual(['blob:late'])
      expect(wrapper.findAll('img')).toHaveLength(0)
    })

    it('the photo is still listed when no picture can be made for it', async () => {
      setOffline({ photos: { url: vi.fn(async () => null) } })
      const wrapper = mountPicker({ pending: [{ photoId: 'a', state: 'queued' }] })
      await flushPromises()

      expect(wrapper.findAll('[data-testid="device-photo-pending"]')).toHaveLength(1)
      expect(wrapper.find('img').exists()).toBe(false)
    })

    it('can be added to an item that is itself waiting (a negative id)', async () => {
      const wrapper = mountPicker({ deviceId: -3 })
      const { file } = await pick(wrapper, TAKE)

      expect(store.addDevicePhoto).toHaveBeenCalledWith(5, -3, file)
    })
  })

  it('speaks French', () => {
    const wrapper = mountPicker({ serverCount: 1 }, 'fr')

    expect(wrapper.text()).toContain('Prendre une photo')
    expect(wrapper.text()).toContain('Choisir une photo')
    expect(wrapper.find('[data-testid="device-photo-count"]').text()).toBe('1 photo sur 5')
  })

  it.each([
    ['fr', 0, '0 photos sur 5'],
    ['fr', 3, '3 photos sur 5'],
    ['fr-BE', 1, '1 photo sur 5'],
    ['fr-BE', 4, '4 photos sur 5'],
    ['en', 1, '1 of 5 photos'],
  ])('counts photos in %s with the right plural (%i)', (locale, serverCount, expected) => {
    const wrapper = mountPicker({ serverCount }, locale)

    expect(wrapper.find('[data-testid="device-photo-count"]').text()).toBe(expected)
  })
})
