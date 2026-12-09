#!/usr/bin/env node
// Compares the CSS of a full production build of the working tree with the
// build of BASE. Catches what the per-file check cannot: anything the minifier
// does differently once values are var() references.
//
//   node scripts/theme-proof/build-diff.mjs [--no-build] [--max N]
//
// Without --no-build it runs `nuxi generate` for the working tree (API base
// http://localhost:8012) into <proof dir>/work-build; the BASE build is read
// from <proof dir>/base-build. Compared: every CSS file in _nuxt/, tokens
// resolved to their classic values, [data-v-hash] reduced to [data-v] in selectors (scoped stays distinct from unscoped), as a
// multiset of (at-rule, selector, property, value); plus the entry stylesheet
// in order. Exit 1 on any difference.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLIENT, PROOF_DIR, describeDiff, diffEntries, flatten, keyOf, loadTokens, prepareWorking } from './lib.mjs'

const args = process.argv.slice(2)
const noBuild = args.includes('--no-build')
const maxIdx = args.indexOf('--max')
const max = maxIdx >= 0 ? Number(args[maxIdx + 1]) : 300
const baseBuild = join(PROOF_DIR, 'base-build')
const workBuild = join(PROOF_DIR, 'work-build')

if (!noBuild) {
  console.log('building the working tree (nuxi generate) ...')
  mkdirSync(PROOF_DIR, { recursive: true })
  const r = spawnSync('npx', ['nuxi', 'generate'], {
    cwd: CLIENT,
    env: { ...process.env, NUXT_PUBLIC_API_BASE: 'http://localhost:8012' },
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
  const log = join(PROOF_DIR, 'work-build.log')
  writeFileSync(log, (r.stdout || '') + (r.stderr || ''))
  if (r.status !== 0) {
    console.error(`build failed (see ${log})`)
    process.exit(2)
  }
  rmSync(workBuild, { recursive: true, force: true })
  cpSync(join(CLIENT, '.output/public'), workBuild, { recursive: true })
}

for (const d of [baseBuild, workBuild]) {
  if (!existsSync(join(d, '_nuxt'))) {
    console.error(`no build at ${d}`)
    process.exit(2)
  }
}

// The scope hash differs per build, but whether a rule is scoped must not:
// an unscoped rule reaches elements a scoped one does not.
const stripScope = (e) => ({ ...e, sel: e.sel.replace(/\[data-v-[0-9a-f]+\]/g, '[data-v]') })

function load(dir) {
  const files = readdirSync(join(dir, '_nuxt')).filter((f) => f.endsWith('.css'))
  const all = []
  let entry = []
  for (const f of files) {
    const entries = flatten(readFileSync(join(dir, '_nuxt', f), 'utf8')).map(stripScope)
    all.push(...entries)
    if (/^entry\./.test(f)) entry = entries
  }
  return { all, entry }
}

const base = load(baseBuild)
const work = load(workBuild)
const tokens = loadTokens(join(CLIENT, 'app'))

// The :root custom properties Bootstrap compiles live in the entry stylesheet.
const baseRootEntries = base.entry
const prepared = prepareWorking(work.all, tokens, baseRootEntries, { tokensRoot: true })
const preparedEntry = prepareWorking(work.entry, tokens, baseRootEntries, { tokensRoot: true })

const lines = []
for (const p of prepared.problems) lines.push(`build | ${p.e.ctx.join(' > ') || '-'} | ${p.e.sel || '-'} | ${p.e.prop} | ${p.text}`)

// Multiset comparison across every CSS file.
const counts = new Map()
const sample = new Map()
for (const e of base.all) {
  const k = keyOf(e)
  counts.set(k, (counts.get(k) || 0) + 1)
  sample.set(k, e)
}
for (const e of prepared.entries) {
  const k = keyOf(e)
  counts.set(k, (counts.get(k) || 0) - 1)
  if (!sample.has(k)) sample.set(k, e)
}
const missing = [] // in BASE, not enough in working
const extra = [] // in working, not in BASE
for (const [k, n] of counts) {
  for (let i = 0; i < Math.abs(n); i++) (n > 0 ? missing : extra).push(sample.get(k))
}
const ops = [...missing.map((e) => ({ type: 'del', e })), ...extra.map((e) => ({ type: 'ins', e }))]
lines.push(...describeDiff(ops, 'all CSS files (multiset)'))

// Ordered comparison of the entry stylesheet.
lines.push(...describeDiff(diffEntries(base.entry, preparedEntry.entries), 'entry stylesheet (ordered)'))

console.log(`BASE: ${base.all.length} declarations in ${readdirSync(join(baseBuild, '_nuxt')).filter((f) => f.endsWith('.css')).length} css files`)
console.log(`work: ${work.all.length} declarations in ${readdirSync(join(workBuild, '_nuxt')).filter((f) => f.endsWith('.css')).length} css files`)
lines.slice(0, max).forEach((l) => console.log(l))
if (lines.length > max) console.log(`... and ${lines.length - max} more`)
if (lines.length) {
  console.log(`\n${lines.length} difference(s)`)
  process.exit(1)
}
console.log('build CSS identical to BASE: 0 differences')
