// The offline layer starts here. Other plugins that need to know whether it is
// on (the session bootstrap) depend on this name, so it runs first.
export default defineNuxtPlugin({
  name: 'offline',
  setup() {},
})
