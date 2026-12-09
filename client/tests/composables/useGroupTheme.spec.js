import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGroupTheme } from '../../app/composables/useGroupTheme.js'
import { useThemeStore } from '../../app/stores/theme.js'

const root = document.documentElement

function rsProperties() {
  return Array.from(root.style).filter((name) => name.startsWith('--rs-'))
}

// A stand-in for a group page: it has a group (loading, then loaded) and calls
// the composable.
function groupPage(group) {
  return defineComponent({
    setup() {
      useGroupTheme(group)
      return () => null
    },
  })
}

describe('composables/useGroupTheme', () => {
  let pinia

  beforeEach(async () => {
    localStorage.clear()
    root.removeAttribute('data-rs-theme')
    root.removeAttribute('data-rs-custom')
    root.removeAttribute('style')
    pinia = createPinia()
    setActivePinia(pinia)
    vi.stubGlobal('defineNuxtPlugin', (fn) => fn)

    const plugin = await import('../../app/plugins/theme.client.ts')
    plugin.default()
    await nextTick()
  })

  const mountPage = (group) => mount(groupPage(group), { global: { plugins: [pinia] } })

  it('sets the group theme while the page is mounted and the group loaded', async () => {
    const theme = useThemeStore()
    const group = ref(null)
    const wrapper = mountPage(group)

    expect(theme.groupTheme).toBeNull()

    group.value = { id: 1, theme: { accent: '#7c3aed' } }
    await nextTick()

    expect(theme.groupTheme).toEqual({ accent: '#7c3aed' })
    expect(root.style.getPropertyValue('--rs-accent')).toBe('#7c3aed')

    wrapper.unmount()
  })

  it('leaves no inline --rs-* property and no data-rs-custom after the page is left', async () => {
    const wrapper = mountPage(ref({ id: 1, theme: { accent: '#7c3aed', highlight: '#ffd1dc' } }))
    await nextTick()

    expect(root.hasAttribute('data-rs-custom')).toBe(true)
    expect(rsProperties().length).toBeGreaterThan(0)

    wrapper.unmount()
    await nextTick()

    expect(rsProperties()).toEqual([])
    expect(root.hasAttribute('data-rs-custom')).toBe(false)
    expect(useThemeStore().groupTheme).toBeNull()
  })

  it('clears when the group changes to one with no theme', async () => {
    const group = ref({ id: 1, theme: { accent: '#7c3aed' } })
    const wrapper = mountPage(group)
    await nextTick()

    group.value = { id: 2, theme: null }
    await nextTick()

    expect(useThemeStore().groupTheme).toBeNull()
    expect(root.hasAttribute('data-rs-custom')).toBe(false)

    wrapper.unmount()
  })

  it('switches to the next group\'s colours', async () => {
    const group = ref({ id: 1, theme: { accent: '#7c3aed' } })
    const wrapper = mountPage(group)
    await nextTick()

    group.value = { id: 2, theme: { accent: '#c2410c' } }
    await nextTick()

    expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')

    wrapper.unmount()
  })

  it('accepts a getter or a plain object', async () => {
    const wrapper = mountPage(() => ({ theme: { accent: '#7c3aed' } }))
    await nextTick()

    expect(useThemeStore().groupTheme).toEqual({ accent: '#7c3aed' })

    wrapper.unmount()
  })

  it('does not clear the next page\'s group theme when the old page is unmounted after it', async () => {
    const first = mountPage(ref({ theme: { accent: '#7c3aed' } }))
    const second = mountPage(ref({ theme: { accent: '#c2410c' } }))
    await nextTick()

    first.unmount()
    await nextTick()

    expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')

    second.unmount()
    await nextTick()
    expect(rsProperties()).toEqual([])
  })

  it('leaves the site colours in place when a group page is left', async () => {
    useThemeStore().setSite({ theme: { accent: '#c2410c' } })
    const wrapper = mountPage(ref({ theme: { accent: '#7c3aed' } }))
    await nextTick()
    expect(root.style.getPropertyValue('--rs-accent')).toBe('#7c3aed')

    wrapper.unmount()
    await nextTick()

    expect(root.style.getPropertyValue('--rs-accent')).toBe('#c2410c')
    expect(root.hasAttribute('data-rs-custom')).toBe(true)
  })
})
