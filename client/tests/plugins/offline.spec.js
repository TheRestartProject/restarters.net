import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOffline, setOffline } from '../../app/offline/runtime.js'
import { createMemoryStorage } from '../../app/offline/storage.js'
import { useOfflineStore } from '../../app/stores/offline.js'

const phone = vi.hoisted(() => ({
  native: false,
  listeners: {},
  appBroken: false,
  openStorage: null,
  request: null,
}))

vi.mock('ofetch', () => ({ ofetch: (...args) => phone.request(...args) }))

vi.mock('../../app/offline/storage.js', async (original) => ({
  ...(await original()),
  openIdbStorage: (...args) => phone.openStorage(...args),
}))

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => phone.native } }))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: (name, fn) => {
      if (phone.appBroken) {
        throw new Error('plugin missing')
      }
      phone.listeners[name] = fn

      return Promise.resolve({ remove() {} })
    },
  },
}))

vi.mock('@capacitor/network', () => ({
  Network: {
    addListener: (name, fn) => {
      phone.listeners[name] = fn

      return Promise.resolve({ remove() {} })
    },
  },
}))

const NO_SIGNAL = new TypeError('Failed to fetch')

describe('plugins/offline', () => {
  let config
  let router
  let nuxtApp
  let added

  beforeEach(() => {
    // Each run adds page-wide listeners; the next test must not hear the last one's.
    added = []
    for (const target of [window, document]) {
      const add = target.addEventListener.bind(target)
      vi.spyOn(target, 'addEventListener').mockImplementation((...args) => {
        added.push([target, args])

        return add(...args)
      })
    }

    setActivePinia(createPinia())
    setOffline(null)
    phone.native = false
    phone.listeners = {}
    phone.appBroken = false
    phone.openStorage = vi.fn(async () => createMemoryStorage())
    phone.request = vi.fn(async () => {
      throw NO_SIGNAL
    })
    config = { public: { offline: 'on', apiBase: 'http://api.test' } }
    router = { afterEach: vi.fn() }
    nuxtApp = {
      $api: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => ({ data: [] }) }) }),
      $rawApi: {
        device: {},
        event: {},
        session: { fetch: vi.fn(() => new Promise(() => {})) },
      },
      $i18n: { t: (key) => key },
    }
    vi.stubGlobal('useRuntimeConfig', () => config)
    vi.stubGlobal('useRouter', () => router)
    vi.stubGlobal('defineNuxtPlugin', (plugin) => (typeof plugin === 'function' ? plugin : plugin.setup))
    window.localStorage.clear()
  })

  afterEach(() => {
    for (const [target, args] of added) {
      target.removeEventListener(args[0], args[1], args[2])
    }
    vi.restoreAllMocks()
    getOffline()?.stop()
    setOffline(null)
    vi.unstubAllGlobals()
  })

  async function runPlugin() {
    const mod = await import('../../app/plugins/offline.client.ts')
    await mod.default(nuxtApp)
  }

  describe('the switch', () => {
    it("'on' starts the layer", async () => {
      await runPlugin()

      expect(getOffline()).toBeTruthy()
      expect(phone.openStorage).toHaveBeenCalled()
      expect(useOfflineStore().enabled).toBe(true)
    })

    it("'off' leaves everything alone: no storage opened, nothing registered", async () => {
      config.public.offline = 'off'

      await runPlugin()

      expect(getOffline()).toBeNull()
      expect(phone.openStorage).not.toHaveBeenCalled()
      expect(useOfflineStore().enabled).toBe(false)
      expect(router.afterEach).not.toHaveBeenCalled()
    })

    it('anything else is off too', async () => {
      config.public.offline = undefined

      await runPlugin()

      expect(getOffline()).toBeNull()
    })

    it("'optin' without the flag stays off", async () => {
      config.public.offline = 'optin'

      await runPlugin()

      expect(getOffline()).toBeNull()
      expect(phone.openStorage).not.toHaveBeenCalled()
    })

    it("'optin' with another value in the flag stays off", async () => {
      config.public.offline = 'optin'
      window.localStorage.setItem('restarters_offline', '0')

      await runPlugin()

      expect(getOffline()).toBeNull()
    })

    it("'optin' with the flag set starts the layer", async () => {
      config.public.offline = 'optin'
      window.localStorage.setItem('restarters_offline', '1')

      await runPlugin()

      expect(getOffline()).toBeTruthy()
    })

    it("'optin' with blocked localStorage stays off and does not throw", async () => {
      config.public.offline = 'optin'
      const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
        throw new Error('blocked')
      })

      try {
        await expect(runPlugin()).resolves.toBeUndefined()
      } finally {
        blocked.mockRestore()
      }

      expect(getOffline()).toBeNull()
    })
  })

  describe('storage that will not open', () => {
    it('leaves the layer off, says so, and the app starts', async () => {
      phone.openStorage = vi.fn(async () => {
        throw new Error('IndexedDB is not available')
      })

      await expect(runPlugin()).resolves.toBeUndefined()

      expect(getOffline()).toBeNull()
      expect(useOfflineStore().unavailable).toBe(true)
      expect(useOfflineStore().enabled).toBe(false)
    })
  })

  describe('starting', () => {
    it('does not wait for any request', async () => {
      phone.request = vi.fn(() => new Promise(() => {}))

      await expect(
        Promise.race([runPlugin().then(() => 'started'), new Promise((r) => setTimeout(() => r('waited'), 500))]),
      ).resolves.toBe('started')
    })

    it('clears what a page said about itself on every route change', async () => {
      await runPlugin()
      const store = useOfflineStore()
      store.noteNotSaved()
      store.noteServedFromCache(5)

      router.afterEach.mock.calls[0][0]()

      expect(store.notSaved).toBe(false)
      expect(store.servedFromCache).toBeNull()
    })
  })

  describe('hints', () => {
    it('the browser coming back, going away, and the page hiding or showing all reach the layer', async () => {
      await runPlugin()
      const services = getOffline()
      const hint = vi.spyOn(services.connectivity, 'hint')
      const pause = vi.spyOn(services, 'pause')
      const resume = vi.spyOn(services, 'resume')

      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('offline'))
      expect(hint).toHaveBeenCalledTimes(2)

      const visibility = vi.spyOn(document, 'visibilityState', 'get')
      visibility.mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      expect(pause).toHaveBeenCalled()

      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      expect(resume).toHaveBeenCalled()
      visibility.mockRestore()
    })

    it('listens to the phone only on a native platform', async () => {
      await runPlugin()
      await new Promise((r) => setTimeout(r, 20))

      expect(phone.listeners).toEqual({})
    })

    it('on a phone: app resume and pause and network changes are hints', async () => {
      phone.native = true
      await runPlugin()
      await vi.waitFor(() => expect(Object.keys(phone.listeners).sort()).toEqual(['networkStatusChange', 'pause', 'resume']))
      const services = getOffline()
      const hint = vi.spyOn(services.connectivity, 'hint')
      const pause = vi.spyOn(services, 'pause')
      const resume = vi.spyOn(services, 'resume')

      phone.listeners.resume()
      phone.listeners.pause()
      phone.listeners.networkStatusChange({ connected: false })

      expect(resume).toHaveBeenCalled()
      expect(pause).toHaveBeenCalled()
      expect(hint).toHaveBeenCalledWith('network')
    })

    it('a plugin that is missing cannot break start-up, and the others still listen', async () => {
      phone.native = true
      phone.appBroken = true

      await expect(runPlugin()).resolves.toBeUndefined()

      await vi.waitFor(() => expect(phone.listeners.networkStatusChange).toBeTypeOf('function'))
      expect(getOffline()).toBeTruthy()
    })
  })

  describe('images that cannot load', () => {
    function failingImage() {
      const img = document.createElement('img')
      img.setAttribute('src', 'http://api.test/uploads/group.png')
      document.body.appendChild(img)
      img.dispatchEvent(new Event('error'))

      return img
    }

    it('are hidden (keeping their space) while there is no signal', async () => {
      await runPlugin()
      await vi.waitFor(() => expect(getOffline().connectivity.online).toBe(false))

      const img = failingImage()

      expect(img.classList.contains('img-unavailable')).toBe(true)
      expect(document.head.textContent).toContain('.img-unavailable')
      expect(document.head.textContent).not.toMatch(/display:\s*none/)
    })

    it('are shown again, and asked for once more, when the connection returns', async () => {
      document.body.innerHTML = ''
      await runPlugin()
      await vi.waitFor(() => expect(getOffline().connectivity.online).toBe(false))
      const img = failingImage()
      const asked = vi.spyOn(HTMLImageElement.prototype, 'src', 'set')

      useOfflineStore().setOnline(true)

      expect(img.classList.contains('img-unavailable')).toBe(false)
      expect(asked).toHaveBeenCalledTimes(1)
      expect(asked).toHaveBeenCalledWith('http://api.test/uploads/group.png')
    })

    it('are left alone when the site can be reached (the picture itself is the problem)', async () => {
      phone.request = vi.fn(async () => ({ data: { spare_parts: [] } }))
      await runPlugin()
      await vi.waitFor(() => expect(phone.request).toHaveBeenCalled())
      await new Promise((r) => setTimeout(r, 10))
      expect(getOffline().connectivity.online).toBe(true)

      expect(failingImage().classList.contains('img-unavailable')).toBe(false)
    })
  })
})
