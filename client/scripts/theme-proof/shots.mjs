#!/usr/bin/env node
// Screenshot smoke test for comparing two static builds of the client.
//   node shots.mjs capture --build-dir <dir> --label <label> [--only a,b] [--viewport 1440x900] [--build] [--concurrency 3]
//   node shots.mjs compare <labelA> <labelB>
//   node shots.mjs selfcheck [--build-dir <dir>]
// See SHOTS.md.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveBuild } from './shots-server.mjs'
import { launch, signInOnce, pickClock, captureOne } from './shots-browser.mjs'
import { PAGES, VIEWPORTS } from './shots-pages.mjs'
import { buildEnv } from './shots-config.mjs'
import { compareLabels } from './shots-compare.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientDir = path.resolve(here, '..', '..')
const proofRoot = process.env.THEME_PROOF_DIR || path.join(os.tmpdir(), 'restarters-theme-proof')
const shotsRoot = path.join(proofRoot, 'shots')
const BASE_BUILD = path.join(proofRoot, 'base-build')
const ATTEMPTS = 3
const WORK_BUILD = path.join(proofRoot, 'work-build')

function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--build') opts.build = true
    else if (a.startsWith('--')) opts[a.slice(2)] = argv[++i]
    else opts._.push(a)
  }
  return opts
}

// Builds the working tree into the work-build folder. Never touches base-build,
// and a lock folder stops two builds running together.
function buildWork() {
  const lock = path.join(proofRoot, 'build.lock')
  try {
    mkdirSync(lock)
  } catch {
    throw new Error(`another build holds ${lock}`)
  }
  try {
    execFileSync('npx', ['nuxi', 'generate'], { // NOSONAR: a developer's tool, run from their own PATH
      cwd: clientDir,
      stdio: 'inherit',
      env: buildEnv(),
    })
    rmSync(WORK_BUILD, { recursive: true, force: true })
    cpSync(path.join(clientDir, '.output', 'public'), WORK_BUILD, { recursive: true })
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}

async function capture({ buildDir, label, only, viewport, concurrency = 3, build }) {
  if (build) {
    if (path.resolve(buildDir) === BASE_BUILD) throw new Error('refusing to rebuild base-build')
    buildWork()
  }
  if (!existsSync(path.join(buildDir, '200.html'))) throw new Error(`${buildDir} has no 200.html`)

  const entries = only ? PAGES.filter((p) => only.includes(p.name)) : PAGES
  if (only && entries.length !== only.length) {
    const known = new Set(PAGES.map((p) => p.name))
    throw new Error(`unknown names: ${only.filter((n) => !known.has(n)).join(', ')}`)
  }
  const viewports = viewport ? [viewport] : VIEWPORTS
  const outRoot = path.join(shotsRoot, label)
  rmSync(outRoot, { recursive: true, force: true })
  mkdirSync(outRoot, { recursive: true })

  const server = await serveBuild(buildDir)
  const browser = await launch(clientDir)
  const failures = []
  const skipped = []
  let done = 0
  const started = Date.now()
  try {
    const needed = [...new Set(entries.map((e) => e.user).filter(Boolean))]
    const tokens = await signInOnce(needed.length ? [...new Set([...needed, 'host'])] : ['host'])
    const clock = await pickClock(tokens.host)

    const jobs = []
    for (const entry of entries) for (const vp of viewports) jobs.push({ entry, vp })
    let next = 0
    const worker = async () => {
      while (next < jobs.length) {
        const { entry, vp } = jobs[next++]
        const vpName = `${vp.w}x${vp.h}`
        const outFile = path.join(outRoot, vpName, `${entry.name}.png`)
        // A capture can fail for a moment under load (a script download that
        // drops, a button that is slow to appear): try up to three times, and
        // record a failure only when every attempt failed.
        let lastError
        let result
        for (let attempt = 1; attempt <= ATTEMPTS && result === undefined; attempt++) {
          try {
            result = await captureOne(browser, entry, { entry, viewport: vp, origin: server.url, tokens, clock, outFile })
          } catch (e) {
            lastError = e
          }
        }
        if (result === 'skip') skipped.push({ viewport: vpName, name: entry.name })
        else if (result === undefined) failures.push({ viewport: vpName, name: entry.name, error: String(lastError.message || lastError).split('\n')[0] })
        done++
        if (done % 10 === 0) console.log(`  ${done}/${jobs.length}`)
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))
    writeFileSync(path.join(outRoot, 'failures.json'), JSON.stringify(failures, null, 2))
    writeFileSync(path.join(outRoot, 'skipped.json'), JSON.stringify(skipped, null, 2))
    writeFileSync(path.join(outRoot, 'meta.json'), JSON.stringify({ buildDir, clock, jobs: jobs.length, captures: jobs.length - skipped.length - failures.length, seconds: Math.round((Date.now() - started) / 1000) }, null, 2))
    console.log(`${label}: ${jobs.length - skipped.length - failures.length} captured, ${skipped.length} skipped, ${failures.length} failed in ${Math.round((Date.now() - started) / 1000)}s (clock ${clock})`)
    for (const f of failures) console.log(`  FAILED ${f.viewport}/${f.name}: ${f.error}`)
  } finally {
    await browser.close()
    await server.close()
  }
  return { failures }
}

async function compare(a, b) {
  const r = await compareLabels(shotsRoot, a, b)
  console.log(`${r.ok ? 'IDENTICAL' : 'DIFFERENT'}: ${r.rows.length} pairs, ${r.bad.length} differing, ${r.failures.length} failed captures. ${r.summary}`)
  for (const x of r.problems) console.log(`  INCOMPLETE: ${x}`)
  for (const x of r.bad.slice(0, 30)) console.log(`  ${x.viewport}/${x.page}: ${x.count === -1 ? x.note : `${x.count} px`}`)
  return r.ok
}

function parseViewport(v) {
  if (!v) return undefined
  const m = /^(\d+)x(\d+)$/.exec(v)
  if (!m) throw new Error(`bad --viewport ${v}`)
  return { w: Number(m[1]), h: Number(m[2]) }
}

const opts = parseArgs(process.argv.slice(2))
const cmd = opts._[0]
const common = () => ({
  only: opts.only ? opts.only.split(',') : undefined,
  viewport: parseViewport(opts.viewport),
  concurrency: opts.concurrency ? Number(opts.concurrency) : 3,
})

try {
  if (cmd === 'capture') {
    const label = opts.label
    if (!label) throw new Error('--label is required')
    const buildDir = path.resolve(opts['build-dir'] || (label.startsWith('base') ? BASE_BUILD : WORK_BUILD))
    const { failures } = await capture({ buildDir, label, build: opts.build, ...common() })
    process.exit(failures.length ? 1 : 0)
  } else if (cmd === 'compare') {
    if (opts._.length !== 3) throw new Error('usage: compare <labelA> <labelB>')
    process.exit((await compare(opts._[1], opts._[2])) ? 0 : 1)
  } else if (cmd === 'selfcheck') {
    const buildDir = path.resolve(opts['build-dir'] || BASE_BUILD)
    const t = Date.now()
    await capture({ buildDir, label: 'base-a', ...common() })
    await capture({ buildDir, label: 'base-b', ...common() })
    const ok = await compare('base-a', 'base-b')
    console.log(`selfcheck ${ok ? 'PASSED' : 'FAILED'} in ${Math.round((Date.now() - t) / 1000)}s`)
    process.exit(ok ? 0 : 1)
  } else {
    console.log('usage: shots.mjs capture|compare|selfcheck (see SHOTS.md)')
    process.exit(2)
  }
} catch (e) {
  console.error(e.message || e)
  process.exit(2)
}
