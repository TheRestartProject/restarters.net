import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ToastContainer from '../../app/components/ToastContainer.vue'
import { useToastStore } from '../../app/stores/toast.js'

function setPhone(matches) {
  const media = { matches, addEventListener: vi.fn((_, fn) => (media.changed = fn)), removeEventListener: vi.fn() }
  vi.stubGlobal('matchMedia', vi.fn(() => media))

  return media
}

function mountContainer() {
  return mount(ToastContainer, { global: { stubs: { BToast: { template: '<div><slot /></div>' } } } })
}

describe('components/ToastContainer', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('closes a confirmation by itself on a phone, but keeps an error', async () => {
    setPhone(true)
    const store = useToastStore()
    mountContainer()

    store.success('Event saved.')
    store.error('Could not save.')
    await Promise.resolve()

    vi.advanceTimersByTime(4900)
    expect(store.toasts).toHaveLength(2)

    vi.advanceTimersByTime(200)
    expect(store.toasts.map((t) => t.variant)).toEqual(['danger'])
  })

  it('closes a confirmation that was already showing when the phone is turned upright', async () => {
    const media = setPhone(false)
    const store = useToastStore()
    mountContainer()
    store.success('Event saved.')
    await Promise.resolve()

    media.matches = true
    media.changed()
    vi.advanceTimersByTime(5100)

    expect(store.toasts).toHaveLength(0)
  })

  it('keeps every message until closed on wider screens', async () => {
    setPhone(false)
    const store = useToastStore()
    mountContainer()

    store.success('Event saved.')
    await Promise.resolve()
    vi.advanceTimersByTime(60000)

    expect(store.toasts).toHaveLength(1)
  })
})
