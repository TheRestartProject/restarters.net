import { resolveOfflineMode, setOffline } from '~/offline/runtime.js'
import { useAuthStore } from '~/stores/auth.js'
import { useDevicesStore } from '~/stores/devices.js'
import { useEventsStore } from '~/stores/events.js'
import { useOfflineStore } from '~/stores/offline.js'
import { useSessionStore } from '~/stores/session.js'
import { useToastStore } from '~/stores/toast.js'

// Pictures that cannot load with no signal (group and profile photos) keep
// their space but are not drawn as a broken-image icon.
const UNAVAILABLE_IMAGE_CSS = '.img-unavailable { visibility: hidden; }'

// The few things the plugin asks of the layer.
interface Services {
  resume(): void
  pause(): void
  connectivity: { hint(reason?: string): void; online: boolean }
}

function readLocalStorage() {
  try {
    return window.localStorage
  } catch {
    // Blocked storage reads as "not opted in".
    return undefined
  }
}

// Each hint only ever makes the app look again; a missing plugin must never
// stop the app starting.
async function listenToThePhone(services: Services) {
  try {
    const { Capacitor } = await import('@capacitor/core')

    if (!Capacitor.isNativePlatform()) {
      return
    }
  } catch {
    return
  }

  try {
    const { App } = await import('@capacitor/app')

    App.addListener('resume', () => services.resume())?.catch?.(() => {})
    App.addListener('pause', () => services.pause())?.catch?.(() => {})
  } catch {
    // Without it the browser's own visibility events still arrive.
  }

  try {
    const { Network } = await import('@capacitor/network')

    // Airplane mode leaves the browser's flag at "online": this is a hint to
    // look, not an answer.
    Network.addListener('networkStatusChange', () => services.connectivity.hint('network'))?.catch?.(() => {})
  } catch {
    // The probe timer still notices.
  }
}

function listenToTheBrowser(services: Services) {
  window.addEventListener('online', () => services.connectivity.hint('online'))
  window.addEventListener('offline', () => services.connectivity.hint('offline'))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      services.pause()
    } else {
      services.resume()
    }
  })
}

function hideImagesThatCannotLoad(services: Services, offlineStore: { $subscribe: (fn: () => void, options?: object) => void; online: boolean }) {
  const style = document.createElement('style')
  style.textContent = UNAVAILABLE_IMAGE_CSS
  document.head.appendChild(style)

  // The error event does not bubble: only the capture phase sees it.
  document.addEventListener(
    'error',
    (event) => {
      const target = event.target

      if (target instanceof HTMLImageElement && services.connectivity.online === false) {
        target.classList.add('img-unavailable')
      }
    },
    true,
  )

  // With the connection back the hidden pictures get one more try.
  let wasOnline = offlineStore.online
  offlineStore.$subscribe(
    () => {
      const online = offlineStore.online

      if (online && !wasOnline) {
        document.querySelectorAll<HTMLImageElement>('img.img-unavailable').forEach((img) => {
          img.classList.remove('img-unavailable')
          // Setting the same address again makes the browser fetch it again.
          const address = img.src
          img.src = address
        })
      }
      wasOnline = online
    },
    { flush: 'sync' },
  )
}

// The offline layer starts here. Other plugins that need to know whether it is
// on (the session bootstrap) depend on this name, so it runs first. Nothing
// here waits for the network: only the phone's own storage.
export default defineNuxtPlugin({
  name: 'offline',
  // Builds on the API objects.
  dependsOn: ['api'],
  async setup(nuxtApp) {
    const config = useRuntimeConfig()
    const on = resolveOfflineMode({ configValue: config.public.offline, localStorage: readLocalStorage() })

    if (!on) {
      return
    }

    // Loaded only now, so that visitors with the layer off never download it.
    const { openIdbStorage } = await import('~/offline/storage.js')
    const { createOffline } = await import('~/offline/index.js')

    const offlineStore = useOfflineStore()
    let storage

    try {
      storage = await openIdbStorage()
    } catch {
      // Queued work in memory would be lost with the process, so there is no
      // fallback: the layer stays off and the person is told.
      offlineStore.setUnavailable()

      return
    }

    const services = createOffline({
      storage,
      api: nuxtApp.$api,
      rawApi: nuxtApp.$rawApi,
      config: { base: config.public.apiBase },
      auth: useAuthStore(),
      session: useSessionStore(),
      offlineStore,
      devicesStore: useDevicesStore(),
      eventsStore: useEventsStore(),
      toast: useToastStore(),
      // The translator is ready later than this plugin; ask it at the time.
      t: (key: string, named?: object, plural?: number) => (nuxtApp.$i18n as unknown as { t: (...args: unknown[]) => string }).t(key, named, plural),
    })

    setOffline(services)
    await services.start()

    listenToTheBrowser(services)
    hideImagesThatCannotLoad(services, offlineStore)
    void listenToThePhone(services)

    // What a page says about itself ("saved on this phone") belongs to that page.
    useRouter()?.afterEach?.(() => offlineStore.clearPageNotes())
  },
})
