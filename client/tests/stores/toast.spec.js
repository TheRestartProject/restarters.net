import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '../../app/stores/toast.js'

describe('stores/toast', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('starts empty', () => {
    const store = useToastStore()
    expect(store.toasts).toEqual([])
  })

  it('push() adds a toast with defaults and returns its id', () => {
    const store = useToastStore()
    const id = store.push({ message: 'Saved' })

    expect(store.toasts).toHaveLength(1)
    expect(store.toasts[0]).toMatchObject({
      id,
      message: 'Saved',
      variant: 'info',
      timeout: 5000,
    })
  })

  it('error() surfaces an APIError-shaped object as a danger toast', () => {
    const store = useToastStore()
    store.error({ status: 422, data: { message: 'Validation failed' } })

    expect(store.toasts[0]).toMatchObject({
      message: 'Validation failed',
      variant: 'danger',
    })
  })

  it('error() surfaces a plain Error message as a danger toast', () => {
    const store = useToastStore()
    store.error(new Error('Network request failed'))

    expect(store.toasts[0]).toMatchObject({
      message: 'Network request failed',
      variant: 'danger',
    })
  })

  it('error() surfaces a plain string as a danger toast', () => {
    const store = useToastStore()
    store.error('Something specific went wrong')

    expect(store.toasts[0]).toMatchObject({
      message: 'Something specific went wrong',
      variant: 'danger',
    })
  })

  it('error() falls back to a generic message for an unrecognized shape', () => {
    const store = useToastStore()
    store.error({})

    expect(store.toasts[0]).toMatchObject({
      message: 'Something went wrong. Please try again.',
      variant: 'danger',
    })
  })

  it('success() pushes a success-variant toast', () => {
    const store = useToastStore()
    store.success('Group updated')

    expect(store.toasts[0]).toMatchObject({
      message: 'Group updated',
      variant: 'success',
    })
  })

  it('dismiss() removes only the matching toast', () => {
    const store = useToastStore()
    const id1 = store.push({ message: 'One' })
    const id2 = store.push({ message: 'Two' })

    store.dismiss(id1)

    expect(store.toasts).toHaveLength(1)
    expect(store.toasts[0].id).toBe(id2)
  })

  it('clear() empties the toast queue', () => {
    const store = useToastStore()
    store.push({ message: 'One' })
    store.push({ message: 'Two' })

    store.clear()

    expect(store.toasts).toEqual([])
  })

  describe('offline errors', () => {
    afterEach(() => {
      vi.stubGlobal('useNuxtApp', () => ({ $api: undefined, $i18n: undefined }))
    })

    it('error() shows the plain-English message for an offline error when there is no translator', () => {
      const store = useToastStore()
      store.error({ offline: true, message: 'API request failed: GET /x (null)' })

      expect(store.toasts[0]).toMatchObject({
        message: 'No connection. This needs the internet.',
        variant: 'danger',
      })
    })

    it('error() uses the translator when there is one', () => {
      const t = vi.fn(() => 'Pas de connexion. Il faut Internet pour cela.')
      vi.stubGlobal('useNuxtApp', () => ({ $i18n: { t } }))

      const store = useToastStore()
      store.error({ offline: true })

      expect(t).toHaveBeenCalledWith('client.offline.needs_connection')
      expect(store.toasts[0].message).toBe('Pas de connexion. Il faut Internet pour cela.')
    })

    it('error() leaves an error with offline false alone', () => {
      const store = useToastStore()
      store.error({ offline: false, message: 'Nope' })

      expect(store.toasts[0].message).toBe('Nope')
    })
  })

  describe('upsert()', () => {
    it('shows a toast under a key', () => {
      const store = useToastStore()
      const id = store.upsert('saved', '1 saved on this phone')

      expect(store.toasts).toHaveLength(1)
      expect(store.toasts[0]).toMatchObject({
        id,
        message: '1 saved on this phone',
        variant: 'info',
      })
    })

    it('replaces the text of the toast still on screen with the same key', () => {
      const store = useToastStore()
      const first = store.upsert('saved', '1 saved on this phone')
      const second = store.upsert('saved', '2 saved on this phone')

      expect(store.toasts).toHaveLength(1)
      expect(second).toBe(first)
      expect(store.toasts[0].message).toBe('2 saved on this phone')
    })

    it('shows a new toast once the earlier one was dismissed', () => {
      const store = useToastStore()
      const first = store.upsert('saved', '1 saved on this phone')
      store.dismiss(first)
      const second = store.upsert('saved', '1 saved on this phone')

      expect(store.toasts).toHaveLength(1)
      expect(second).not.toBe(first)
    })

    it('keeps different keys apart', () => {
      const store = useToastStore()
      store.upsert('a', 'A')
      store.upsert('b', 'B', 'success')

      expect(store.toasts.map((t) => t.message)).toEqual(['A', 'B'])
      expect(store.toasts[1].variant).toBe('success')
    })
  })

  describe('a message that hides by itself', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('stays until it is closed unless it asks to hide', () => {
      const store = useToastStore()
      store.push({ message: 'Saved' })
      store.success('Done')
      store.error('Failed')
      store.upsert('k', 'Counted')

      vi.advanceTimersByTime(60 * 60 * 1000)

      expect(store.toasts.map((t) => t.message)).toEqual(['Saved', 'Done', 'Failed', 'Counted'])
    })

    it('goes after the time it asked for, and leaves the others', () => {
      const store = useToastStore()
      store.push({ message: 'Stays' })
      store.push({ message: 'Goes', autoHide: 6000 })
      store.success('Goes too', { autoHide: 4000 })

      vi.advanceTimersByTime(3999)
      expect(store.toasts.map((t) => t.message)).toEqual(['Stays', 'Goes', 'Goes too'])

      vi.advanceTimersByTime(1)
      expect(store.toasts.map((t) => t.message)).toEqual(['Stays', 'Goes'])

      vi.advanceTimersByTime(2000)
      expect(store.toasts.map((t) => t.message)).toEqual(['Stays'])
    })

    it('starts its time again when its text is replaced', () => {
      const store = useToastStore()
      store.upsert('saved', '1 waiting', 'info', { autoHide: 6000 })

      vi.advanceTimersByTime(5000)
      store.upsert('saved', '2 waiting', 'info', { autoHide: 6000 })

      vi.advanceTimersByTime(5000)
      expect(store.toasts.map((t) => t.message)).toEqual(['2 waiting'])

      vi.advanceTimersByTime(1000)
      expect(store.toasts).toEqual([])
    })

    it('closing it by hand, or clearing them all, leaves no timer behind', () => {
      const store = useToastStore()
      const first = store.push({ message: 'A', autoHide: 6000 })
      store.push({ message: 'B', autoHide: 6000 })

      store.dismiss(first)
      store.clear()

      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
