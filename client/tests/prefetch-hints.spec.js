import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dropOfflinePrefetch, isOfflineSource } from '../scripts/prefetch-hints.mjs'

// A cut-down build manifest, in the shape Nuxt hands to the build:manifest hook.
function manifest() {
  const file = (over) => ({ resourceType: 'script', module: true, prefetch: true, preload: true, ...over })

  return {
    '../node_modules/nuxt/dist/app/entry.js': file({
      isEntry: true,
      file: 'entry.js',
      imports: ['_shared-vue.js'],
      dynamicImports: [
        'offline/index.js',
        'components/offline/OfflineStatus.vue',
        'components/offline/SignOutDialog.vue',
        '../node_modules/@capacitor/network/dist/esm/index.js',
        'pages/group/index.vue',
      ],
      css: ['entry.css'],
    }),
    '_shared-vue.js': file({ file: 'shared-vue.js' }),
    'entry.css': { file: 'entry.css', resourceType: 'style', prefetch: true, preload: true },

    // The offline layer and what only it uses.
    'offline/index.js': file({
      isDynamicEntry: true,
      src: 'offline/index.js',
      file: 'offline.js',
      imports: ['_storage.js', '_shared-vue.js'],
      dynamicImports: ['../node_modules/tus-js-client/lib.esm/browser/index.js'],
    }),
    '_storage.js': file({ file: 'storage.js' }),
    '../node_modules/tus-js-client/lib.esm/browser/index.js': file({ isDynamicEntry: true, file: 'tus.js', imports: ['_tus-core.js'] }),
    '_tus-core.js': file({ file: 'tus-core.js' }),
    'components/offline/OfflineStatus.vue': file({
      isDynamicEntry: true,
      src: 'components/offline/OfflineStatus.vue',
      file: 'status.js',
      imports: ['_sheet.js', '_date.js'],
      css: ['status.css'],
    }),
    '_sheet.js': file({ file: 'sheet.js', css: ['sheet.css', 'modal.css'] }),
    'status.css': { file: 'status.css', resourceType: 'style', prefetch: true, preload: true },
    'sheet.css': { file: 'sheet.css', resourceType: 'style', prefetch: true, preload: true },
    'components/offline/SignOutDialog.vue': file({ isDynamicEntry: true, src: 'components/offline/SignOutDialog.vue', file: 'signout.js' }),
    '../node_modules/@capacitor/network/dist/esm/index.js': file({
      isDynamicEntry: true,
      file: 'network.js',
      dynamicImports: ['../node_modules/@capacitor/network/dist/esm/web.js'],
    }),
    '../node_modules/@capacitor/network/dist/esm/web.js': file({ isDynamicEntry: true, file: 'network-web.js' }),

    // The website's own pages, and things they share with the offline files.
    'pages/group/index.vue': file({
      isDynamicEntry: true,
      src: 'pages/group/index.vue',
      file: 'groups.js',
      imports: ['_date.js', '_shared-vue.js'],
      css: ['modal.css'],
    }),
    '_date.js': file({ file: 'date.js' }),
    'modal.css': { file: 'modal.css', resourceType: 'style', prefetch: true, preload: true },
  }
}

describe('prefetch hints for the offline layer', () => {
  it('knows the offline layer\'s own files and the two phone plugins only it loads', () => {
    // As the build names them: from the `app` folder.
    expect(isOfflineSource('offline/index.js')).toBe(true)
    expect(isOfflineSource('offline/storage.js')).toBe(true)
    expect(isOfflineSource('components/offline/OfflineStatus.vue')).toBe(true)
    expect(isOfflineSource('x', { src: 'components/offline/SyncSheet.vue' })).toBe(true)
    expect(isOfflineSource('app/offline/index.js')).toBe(true)
    expect(isOfflineSource('../node_modules/@capacitor/network/dist/esm/index.js')).toBe(true)
    expect(isOfflineSource('../node_modules/@capacitor/app/dist/esm/web.js')).toBe(true)

    expect(isOfflineSource('pages/group/index.vue')).toBe(false)
    expect(isOfflineSource('stores/offline.js')).toBe(false)
    expect(isOfflineSource('plugins/offline.client.ts')).toBe(false)
    expect(isOfflineSource('../node_modules/@capacitor/core/dist/index.js')).toBe(true)
    expect(isOfflineSource('../node_modules/@capacitor/camera/dist/esm/index.js')).toBe(false)
    expect(isOfflineSource('components/devices/DeviceForm.vue')).toBe(false)
    expect(isOfflineSource('../node_modules/some-offline/index.js')).toBe(false)
  })

  it('takes the hint off the offline files and off everything reached only through them', () => {
    const m = manifest()
    const dropped = dropOfflinePrefetch(m).sort()

    expect(dropped).toEqual([
      '../node_modules/@capacitor/network/dist/esm/index.js',
      '../node_modules/@capacitor/network/dist/esm/web.js',
      '../node_modules/tus-js-client/lib.esm/browser/index.js',
      '_sheet.js',
      '_storage.js',
      '_tus-core.js',
      'components/offline/OfflineStatus.vue',
      'components/offline/SignOutDialog.vue',
      'offline/index.js',
      'sheet.css',
      'status.css',
    ])
    for (const key of dropped) {
      expect(m[key].prefetch, key).toBe(false)
    }
  })

  it('leaves alone the entry, the website\'s pages and anything they share with the offline files', () => {
    const m = manifest()
    dropOfflinePrefetch(m)

    for (const key of ['../node_modules/nuxt/dist/app/entry.js', '_shared-vue.js', 'entry.css', 'pages/group/index.vue', '_date.js', 'modal.css']) {
      expect(m[key].prefetch, key).toBe(true)
    }
  })

  it('only ever switches a hint off: nothing else in the manifest changes', () => {
    const before = manifest()
    const after = manifest()
    dropOfflinePrefetch(after)

    for (const key of Object.keys(before)) {
      expect({ ...after[key], prefetch: null }, key).toEqual({ ...before[key], prefetch: null })
    }
    expect(Object.keys(after)).toEqual(Object.keys(before))
  })

  it('copes with a manifest that names a file it does not list', () => {
    const m = { 'offline/index.js': { file: 'offline.js', prefetch: true, imports: ['_gone.js'], css: ['gone.css'] } }

    expect(dropOfflinePrefetch(m)).toEqual(['offline/index.js'])
  })

  it('names only phone plugins that nothing but the offline plugin imports', () => {
    // If another file starts to import one of them, the website needs its hint back.
    const found = []
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)

        if (entry.isDirectory()) {
          walk(path)
        } else if (/\.(js|ts|vue)$/.test(entry.name) && /@capacitor\/(app|core|network)['"]/.test(readFileSync(path, 'utf-8'))) {
          found.push(path.slice(join(process.cwd(), 'app').length + 1))
        }
      }
    }
    walk(join(process.cwd(), 'app'))

    expect(found).toEqual(['plugins/offline.client.ts'])
  })

  it('is wired into the build', () => {
    const config = readFileSync(join(process.cwd(), 'nuxt.config.ts'), 'utf-8')

    expect(config).toMatch(/'build:manifest'/)
    expect(config).toContain('dropOfflinePrefetch')
  })
})
