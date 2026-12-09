// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'

export default withNuxt(
  // The Capacitor project and its build output are generated, not ours to lint.
  { ignores: ['android/**', 'dist-android/**'] },
)
