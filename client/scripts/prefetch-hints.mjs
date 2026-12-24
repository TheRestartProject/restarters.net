// Idle-download hints for the offline layer.
//
// The page asks the browser to fetch, in idle time, every file a later
// dynamic import might need (<link rel="prefetch">). The offline layer is
// switched on only in the app, where the files are already on the phone. On
// the website those hints would make every visitor download code that never
// runs. This takes the hint off the offline layer's files, and off every file
// that is reached only through them. Loading is unaffected: when the layer is
// on, the files are imported as before.

// The layer's own modules and screens, and the phone plugins that only
// plugins/offline.client.ts loads. The build names its files from the `app`
// folder: `offline/index.js`, `components/offline/OfflineStatus.vue`,
// `../node_modules/@capacitor/app/...`.
const OFFLINE_SOURCE = /(?:^(app\/)?(offline|components\/offline)\/)|(?:(^|\/)node_modules\/@capacitor\/(app|core|network)\/)/

export function isOfflineSource(key, meta = {}) {
  return OFFLINE_SOURCE.test(meta.src || key)
}

// `manifest` is what Nuxt passes to the build:manifest hook. Returns the keys
// whose hint was switched off.
export function dropOfflinePrefetch(manifest, isOffline = isOfflineSource) {
  const keys = Object.keys(manifest)
  const users = new Map(keys.map((key) => [key, []]))

  for (const key of keys) {
    const meta = manifest[key]

    for (const used of [...(meta.imports || []), ...(meta.dynamicImports || []), ...(meta.css || []), ...(meta.assets || [])]) {
      users.get(used)?.push(key)
    }
  }

  const dropped = new Set(keys.filter((key) => !manifest[key].isEntry && isOffline(key, manifest[key])))

  // A shared file follows its users: when every file that uses it is
  // offline-only, so is it. Anything the website also reaches keeps its hint.
  let grew = true

  while (grew) {
    grew = false

    for (const key of keys) {
      const by = users.get(key)

      if (!dropped.has(key) && !manifest[key].isEntry && by.length > 0 && by.every((user) => dropped.has(user))) {
        dropped.add(key)
        grew = true
      }
    }
  }

  for (const key of dropped) {
    manifest[key].prefetch = false
  }

  return [...dropped]
}
