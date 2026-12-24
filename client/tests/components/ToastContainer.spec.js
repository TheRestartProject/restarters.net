import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ToastContainer from '../../app/components/ToastContainer.vue'
import { useToastStore } from '../../app/stores/toast.js'

const BToastStub = { template: '<div class="toast" v-bind="$attrs"><slot /><button class="btn-close" @click="$emit(\'close\')" /></div>' }

function mountContainer() {
  return mount(ToastContainer, { global: { stubs: { BToast: BToastStub } } })
}

describe('components/ToastContainer', () => {
  beforeEach(() => setActivePinia(createPinia()))

  afterEach(() => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: {} }))
  })

  it('shows each message, and closing one removes it', async () => {
    const store = useToastStore()
    store.push({ message: 'One' })
    const second = store.success('Two')
    const wrapper = mountContainer()

    expect(wrapper.findAll('.toast').map((toast) => toast.text())).toEqual(['One', 'Two'])

    await wrapper.find(`[data-testid="toast-${second}"] .btn-close`).trigger('click')
    expect(store.toasts.map((toast) => toast.message)).toEqual(['One'])
  })

  // In the app the tabs at the bottom of the screen are the way around it. A
  // message that stays until it is closed ("No connection. This needs the
  // internet.") must not sit on top of them.
  it('in the app, sits above the tabs at the bottom of a phone screen', () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { isApp: true } }))

    expect(mountContainer().get('[data-testid="toast-container"]').classes()).toContain('toast-container--above-tabs')

    const source = readFileSync(join(process.cwd(), 'app/components/ToastContainer.vue'), 'utf8')
    const rule = /@media \(max-width: 767\.98px\)\s*\{\s*\.toast-container--above-tabs\s*\{([^}]*)\}/.exec(source)
    expect(rule?.[1]).toMatch(/bottom:\s*60px\s*!important/)
  })

  it('on the website it is where it always was', () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { isApp: false } }))
    const container = mountContainer().get('[data-testid="toast-container"]')

    expect(container.classes()).not.toContain('toast-container--above-tabs')
    expect(container.classes()).toEqual(expect.arrayContaining(['position-fixed', 'bottom-0', 'end-0']))
  })
})
