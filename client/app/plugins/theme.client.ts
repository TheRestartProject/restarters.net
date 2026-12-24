import { watch } from 'vue'
import { useSessionStore } from '~/stores/session.js'
import { useThemeStore } from '~/stores/theme.js'

// Keeps <html> in step with the theme store: data-rs-theme="modern" for the
// modern look (no attribute is classic), and, only while custom colours apply,
// the derived --rs-* properties inline plus data-rs-custom. The first-paint
// script in the page head (utils/themeBootScript.js) has already done the same
// for what the last visit left behind, so the first run here normally changes
// nothing: no flash.
export default defineNuxtPlugin(() => {
  const session = useSessionStore()
  const theme = useThemeStore()
  const root = document.documentElement

  // Every property this plugin (or the first-paint script) put on <html>, so
  // none is left behind when the colours stop applying.
  let applied: string[] = Array.from(root.style).filter((name) => name.startsWith('--rs-'))

  function apply() {
    if (theme.look === 'modern') {
      root.setAttribute('data-rs-theme', 'modern')
    } else {
      root.removeAttribute('data-rs-theme')
    }

    for (const name of applied) {
      root.style.removeProperty(name)
    }

    const properties: Record<string, string> = theme.customProperties
    applied = Object.keys(properties)

    for (const name of applied) {
      root.style.setProperty(name, properties[name])
    }

    if (applied.length > 0) {
      root.setAttribute('data-rs-custom', '')
    } else {
      root.removeAttribute('data-rs-custom')
    }
  }

  // Once the session says which site this is. Before that (or if it never
  // loads) the saved site theme stays, as the first-paint script applied it.
  watch(
    () => [session.loaded, session.site],
    () => {
      if (session.loaded) {
        theme.setSite(session.site)
      }
    },
    { immediate: true },
  )

  watch(() => [theme.look, theme.customProperties], apply, { immediate: true })
})
