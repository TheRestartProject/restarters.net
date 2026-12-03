import { watch } from 'vue'
import { useAuthStore } from '~/stores/auth.js'
import { useSessionStore } from '~/stores/session.js'
import { analyticsConsentNow, useCookieConsent } from '~/composables/useCookieConsent.js'
import {
  configureUsageLog,
  describeChange,
  describeForm,
  describeTarget,
  filledFields,
  flush,
  forget,
  formValues,
  record,
  routePattern,
} from '~/utils/usageLog.js'

// Usage logging: records page views, clicks, field changes and form submits
// (see utils/usageLog.js for what is sent, and utils/usageFields.json for which
// fields have what was typed recorded). Active only while the
// server has it switched on (GET /api/v2/session's config.usage_logging,
// loaded by plugins/session.ts before this runs) and the visitor has said yes
// to analytics on the cookie banner, read afresh each time (so a No in another
// tab counts at once). Saying no stops it and forgets the session id.
export default defineNuxtPlugin(() => {
  const session = useSessionStore()
  const auth = useAuthStore()
  const { analyticsEnabled } = useCookieConsent()

  const router = useRouter()

  configureUsageLog({
    apiBase: useRuntimeConfig().public.apiBase,
    // A fresh read of the consent cookie every time, so a No given in another
    // tab stops recording, sending and the header here at once.
    active: () => Boolean(session.config?.usage_logging) && analyticsConsentNow(),
    getToken: () => auth.token,
    // Links are recorded as the route they lead to, not their path.
    resolveRoute: (path: string) => router.resolve(path),
  })

  watch(analyticsEnabled, (yes) => {
    if (!yes) forget()
  })

  let currentPage: string | null = null

  // Also sees the first navigation, which Nuxt makes once the app is created.
  router.afterEach((to, from, failure) => {
    if (failure) return

    currentPage = routePattern(to)
    record({
      type: 'page_view',
      page: currentPage,
      route_name: to.name ? String(to.name) : null,
      from_page: routePattern(from),
    })
  })

  // Capture phase, so a handler that stops the event still lets it be seen;
  // passive, so recording never delays the page.
  const options = { capture: true, passive: true }

  document.addEventListener('click', (event) => {
    const target = describeTarget(event.target)

    if (target) record({ type: 'click', page: currentPage, target })
  }, options)

  // Filters, searches and other fields outside a form only show up here.
  document.addEventListener('change', (event) => {
    const change = describeChange(event.target)

    if (change) record({ type: 'change', page: currentPage, ...change })
  }, options)

  document.addEventListener('submit', (event) => {
    const form = event.target

    if (form instanceof HTMLFormElement) {
      record({
        type: 'submit',
        page: currentPage,
        form: describeForm(form),
        fields: filledFields(form),
        values: formValues(form),
      })
    }
  }, options)

  // Send what is queued before the tab is hidden or closed.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
  window.addEventListener('pagehide', () => flush())
})
