import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// nuxt.config.ts can't be imported directly outside a Nuxt build context
// (defineNuxtConfig is an ambient macro), so this asserts on the source
// text - enough to catch an accidental flip of the load-bearing options.
const configSource = readFileSync(
  join(process.cwd(), 'nuxt.config.ts'),
  'utf-8'
)

describe('nuxt.config.ts sanity', () => {
  it('is a pure SPA (ssr: false)', () => {
    expect(configSource).toMatch(/ssr:\s*false/)
  })

  it('registers the expected modules', () => {
    for (const mod of [
      '@pinia/nuxt',
      'pinia-plugin-persistedstate/nuxt',
      '@bootstrap-vue-next/nuxt',
      '@nuxtjs/i18n',
    ]) {
      expect(configSource).toContain(mod)
    }
  })

  it('reads the API base and isApp flag from the environment', () => {
    expect(configSource).toContain('NUXT_PUBLIC_API_BASE')
    expect(configSource).toContain('NUXT_PUBLIC_IS_APP')
  })

  it('turns the offline layer on for the app build unless the environment says otherwise', () => {
    expect(configSource).toContain('NUXT_PUBLIC_OFFLINE')
    expect(configSource).toMatch(
      /offline:\s*process\.env\.NUXT_PUBLIC_OFFLINE\s*\|\|\s*\(process\.env\.NUXT_PUBLIC_IS_APP === 'true' \? 'on' : 'off'\)/
    )
  })

  // A string missing from French shows the English text, not its key, as on live.
  it('falls back to English for missing strings', () => {
    const i18nConfig = readFileSync(join(process.cwd(), 'i18n/i18n.config.ts'), 'utf-8')
    expect(i18nConfig).toMatch(/fallbackLocale:\s*'en'/)
  })

  // The first paint must already be in the right look, so the choice is read
  // from a small inline script in the head rather than waiting for the app.
  it('inlines the first-paint theme script in the page head', () => {
    expect(configSource).toMatch(/import\s*\{\s*themeBootScript\s*\}\s*from\s*'\.\/app\/utils\/themeBootScript\.js'/)
    expect(configSource).toMatch(/script:\s*\[[^\]]*innerHTML:\s*themeBootScript/s)
    expect(configSource).not.toMatch(/script:\s*\[[^\]]*\bsrc:/s)
  })
})
