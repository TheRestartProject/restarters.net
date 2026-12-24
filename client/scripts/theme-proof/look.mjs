#!/usr/bin/env node
// look.mjs: photographs named pages in one look, for judging a theme by eye.
//   node look.mjs --label <name> [--theme classic|modern] [--inject] [--only a,b]
//                 [--viewport 412x915[,360x780]] [--locale en|fr|de]
//                 [--custom-accent '#rrggbb'] [--custom-highlight '#rrggbb']
//                 [--build-dir <dir>] [--concurrency 3] [--probe <module>]
// --probe names a module whose default export is async (page, name) => object;
// what it returns is written beside the pictures as probe/<viewport>/<page>.json,
// so sizes and colours can be measured in the same page the picture shows.
// Pictures land in <THEME_PROOF_DIR>/look/<label>/<viewport>/<page>.png.
//
// --inject compiles client/app/assets/css/_theme-modern.scss on its own (it is
// only token values and rules under the modern selector, so a last stylesheet
// is the same as building it in) and appends it to every page, together with
// the heading face served from node_modules. That lets the stylesheet be
// iterated on without a Nuxt build. Without --inject the build's own CSS shows.
// Page list, sign-in and the determinism rules are those of shots.mjs.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { serveBuild } from './shots-server.mjs'
import { launch, signInOnce, pickClock, captureOne } from './shots-browser.mjs'
import { PAGES } from './shots-pages.mjs'
import { RECORDS } from './shots-config.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientDir = path.resolve(here, '..', '..')
const proofRoot = process.env.THEME_PROOF_DIR || path.join(os.tmpdir(), 'restarters-theme-proof')
const lookRoot = path.join(proofRoot, 'look')
const scssFile = path.join(clientDir, 'app', 'assets', 'css', '_theme-modern.scss')
const fontDir = path.join(clientDir, 'node_modules', '@fontsource-variable', 'bricolage-grotesque', 'files')

// The pages that decide whether modern works, in the order a reviewer reads them.
const JUDGED = [
  'home', 'login', 'dashboard', 'group', `group-view-${RECORDS.group}`, 'party', `party-view-${RECORDS.eventLive}`, 'state-item-form-error',
  `party-view-${RECORDS.eventPast}`, 'fixometer', 'profile-edit', 'profile', `networks-${RECORDS.network}`, 'state-confirm-modal',
  'state-account-menu', 'state-button-hover-main', 'state-input-focused',
]
const DEFAULT_VIEWPORTS = ['412x915', '1440x900']

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--inject') opts.inject = true
    else if (a.startsWith('--')) opts[a.slice(2)] = argv[++i]
    else throw new Error(`unexpected argument ${a}`)
  }
  return opts
}

function parseViewports(list) {
  return (list || DEFAULT_VIEWPORTS.join(',')).split(',').map((v) => {
    const m = /^(\d+)x(\d+)$/.exec(v)
    if (!m) throw new Error(`bad --viewport ${v}`)
    return { w: Number(m[1]), h: Number(m[2]) }
  })
}

// The stylesheet as the browser needs it: compiled alone, plus the @font-face
// rules the real build gets from restarters.scss (read from there, with the
// font files pointed at the dev server's /__look/fonts/ route).
function injectedCss() {
  const sass = createRequire(path.join(clientDir, 'package.json'))('sass')
  const compiled = sass.compile(scssFile, { loadPaths: [path.dirname(scssFile)], quietDeps: true, silenceDeprecations: ['import'] }).css
  const main = readFileSync(path.join(path.dirname(scssFile), 'restarters.scss'), 'utf8')
  const faces = (main.match(/@font-face\s*{[^}]*Bricolage[^}]*}/g) || [])
    .map((f) => f.replace(/url\('[^']*\/files\/([^']+)'\)/g, 'url(/__look/fonts/$1)'))
  if (!faces.length) throw new Error('no Bricolage @font-face in restarters.scss')
  return faces.join('\n') + compiled
}

// What the page would hold after the app applied a group's or site's colours.
async function customProperties(look, accent, highlight) {
  const { themeProperties } = await import(pathToFileURL(path.join(clientDir, 'app', 'utils', 'themeColours.js')).href)
  return themeProperties({ ...(accent ? { accent } : {}), ...(highlight ? { highlight } : {}) }, look)
}

// captureOne makes its own context, so the look's settings are put on it by
// wrapping the browser it is given.
function lookBrowser(browser, o) {
  return {
    newContext: async (options) => {
      const context = await browser.newContext(options)
      await context.addInitScript(([theme]) => {
        try { localStorage.setItem('restarters_theme', theme) } catch { /* private mode */ }
      }, [o.theme])
      if (o.css) {
        await context.addInitScript((css) => {
          const style = document.createElement('style')
          style.id = 'look-inject'
          style.textContent = css
          // Last in <head>, as a stylesheet imported last would be, even when
          // the app adds more stylesheets after it.
          const put = () => { if (document.head && document.head.lastElementChild !== style) document.head.appendChild(style) }
          const start = () => { put(); new MutationObserver(put).observe(document.head, { childList: true }) }
          if (document.head) start()
          else document.addEventListener('DOMContentLoaded', start)
        }, o.css)
        await context.route('**/__look/fonts/*', (route) => {
          const file = path.join(fontDir, path.basename(new URL(route.request().url()).pathname))
          return existsSync(file) ? route.fulfill({ status: 200, contentType: 'font/woff2', body: readFileSync(file) }) : route.fulfill({ status: 404, body: '' })
        })
      }
      const addCookies = context.addCookies.bind(context)
      context.addCookies = async (list) => addCookies(list.map((c) => (c.name === 'restarters_locale' ? { ...c, value: o.locale } : c)))
      return context
    },
  }
}

const opts = parseArgs(process.argv.slice(2))
if (!opts.label) throw new Error('--label is required')
const o = {
  theme: opts.theme || 'modern',
  locale: opts.locale || 'en',
  css: opts.inject ? injectedCss() : null,
}
if (!['classic', 'modern'].includes(o.theme)) throw new Error('--theme is classic or modern')
const buildDir = path.resolve(opts['build-dir'] || path.join(proofRoot, 'work-build'))
if (!existsSync(path.join(buildDir, '200.html'))) throw new Error(`${buildDir} has no 200.html`)

const names = opts.only ? opts.only.split(',') : JUDGED
const entries = names.map((n) => {
  const e = PAGES.find((p) => p.name === n)
  if (!e) throw new Error(`unknown page ${n}`)
  return e
})
const viewports = parseViewports(opts.viewport)
const custom = await customProperties(o.theme, opts['custom-accent'], opts['custom-highlight'])
const hasCustom = Object.keys(custom).length > 0

// The app's own plugin may reset <html> once the session loads, so the colours
// go on after the page has settled, before the screenshot.
const probe = opts.probe ? (await import(pathToFileURL(path.resolve(opts.probe)).href)).default : null
const withCustom = (entry, vpName) => {
  if (!hasCustom && !probe) return entry
  return {
    ...entry,
    act: async (page) => {
      if (hasCustom) {
        await page.evaluate((props) => {
          for (const [k, v] of Object.entries(props)) document.documentElement.style.setProperty(k, v)
          document.documentElement.setAttribute('data-rs-custom', '')
        }, custom)
      }
      const r = entry.act ? await entry.act(page) : undefined
      if (probe && r !== 'skip') {
        const file = path.join(outRoot, 'probe', vpName, `${entry.name}.json`)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify(await probe(page, entry.name), null, 1))
      }
      return r
    },
  }
}

const outRoot = path.join(lookRoot, opts.label)
rmSync(outRoot, { recursive: true, force: true })
mkdirSync(outRoot, { recursive: true })
if (o.css) writeFileSync(path.join(outRoot, 'injected.css'), o.css)

const server = await serveBuild(buildDir)
const realBrowser = await launch(clientDir)
const browser = lookBrowser(realBrowser, o)
const failures = []
let exit = 0
try {
  const needed = [...new Set(entries.map((e) => e.user).filter(Boolean).concat('host'))]
  const tokens = await signInOnce(needed)
  const clock = await pickClock(tokens.host)
  const jobs = entries.flatMap((entry) => viewports.map((vp) => ({ entry, vp })))
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const { entry, vp } = jobs[next++]
      const vpName = `${vp.w}x${vp.h}`
      const outFile = path.join(outRoot, vpName, `${entry.name}.png`)
      let last
      let result
      for (let attempt = 1; attempt <= 3 && result === undefined; attempt++) {
        try {
          result = await captureOne(browser, entry, { entry: withCustom(entry, vpName), viewport: vp, origin: server.url, tokens, clock, outFile })
        } catch (e) { last = e }
      }
      if (result === undefined) failures.push(`${vpName}/${entry.name}: ${String(last.message || last).split('\n')[0]}`)
      else if (result === 'skip') console.log(`  skipped ${vpName}/${entry.name}`)
    }
  }
  await Promise.all(Array.from({ length: Number(opts.concurrency || 3) }, worker))
  console.log(`${opts.label}: ${jobs.length - failures.length} of ${jobs.length} captured into ${outRoot}`)
  for (const f of failures) console.log(`  FAILED ${f}`)
  if (failures.length) exit = 1
} finally {
  await realBrowser.close()
  await server.close()
}
process.exit(exit)
