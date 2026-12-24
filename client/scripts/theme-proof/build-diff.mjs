#!/usr/bin/env node
// Compares the CSS of a full production build of the working tree with the
// build of BASE. Catches what the per-file check cannot: anything the minifier
// does differently once values are var() references.
//
//   node scripts/theme-proof/build-diff.mjs [--no-build] [--max N]
//
// Without --no-build it runs `nuxi generate` for the working tree (API base
// THEME_SHOTS_API) into <proof dir>/work-build; the BASE build is read
// from <proof dir>/base-build. The comparison is by meaning, not spelling (see
// sheet-compare.mjs): selector lists are split, shorthands expanded to
// longhands, colours/weights/family quoting canonicalised, keyframe scope hashes
// removed; every rule is compared with the rule of the same component (by scope
// hash, mapped to the component file) or the same stylesheet, and in order. Additions that are
// not differences (look-scoped rules, the verified SVG-fill classes, rules of
// brand-new components) are listed apart. Exit 1 on any difference.
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { BASE_COMMIT, CLIENT, PROOF_DIR, REPO, appDirAt, baseAppDir, flatten, scopeHashes, hasStyle, loadTokens, vueStyleBlocks, walkFiles } from './lib.mjs'
import { compareSheets } from './sheet-compare.mjs'
import { buildUsage, checkTemplate, styleBlocksOf } from './template-check.mjs'
import { collectOthers } from './check.mjs'
import { buildEnv } from './shots-config.mjs'

const args = process.argv.slice(2)
const noBuild = args.includes('--no-build')
const maxIdx = args.indexOf('--max')
const max = maxIdx >= 0 ? Number(args[maxIdx + 1]) : 300
const baseBuild = join(PROOF_DIR, 'base-build')
const workBuild = join(PROOF_DIR, 'work-build')

if (!noBuild) {
  console.log('building the working tree (nuxi generate) ...')
  mkdirSync(PROOF_DIR, { recursive: true })
  const r = spawnSync('npx', ['nuxi', 'generate'], { // NOSONAR: a developer's tool, run from their own PATH
    cwd: CLIENT,
    env: buildEnv(),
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

// A base build is only a fair comparison for the commit it was made from. The
// build records that commit; a build without the record is taken on trust.
const builtFrom = join(baseBuild, '.built-from')
if (existsSync(builtFrom)) {
  const recorded = readFileSync(builtFrom, 'utf8').trim()
  if (!recorded.startsWith(BASE_COMMIT) && !BASE_COMMIT.startsWith(recorded)) {
    console.error(`${baseBuild} was built from ${recorded}, but BASE is ${BASE_COMMIT}: build that commit into a THEME_PROOF_DIR of its own`)
    process.exit(2)
  }
} else {
  console.log(`note: ${baseBuild} does not say which commit it was built from; it must be a build of ${BASE_COMMIT}`)
}

for (const d of [baseBuild, workBuild]) {
  if (!existsSync(join(d, '_nuxt'))) {
    console.error(`no build at ${d}`)
    process.exit(2)
  }
}

const load = (dir) =>
  readdirSync(join(dir, '_nuxt'))
    .filter((f) => f.endsWith('.css'))
    .sort()
    .map((f) => ({ name: f, css: readFileSync(join(dir, '_nuxt', f), 'utf8'), entry: /^entry\./.test(f) }))

const base = load(baseBuild)
const work = load(workBuild)
const appDir = join(CLIENT, 'app')
const tokens = loadTokens(appDir)
const baseEntry = flatten((base.find((f) => f.entry) || { css: '' }).css)

// The scope hash of a component is sha256(path relative to app/ + source), eight
// hex digits. The build is of a committed tree that may have moved on, so the
// hash of every version of a new file since BASE counts.
function newComponentHashes() {
  const baseDir = baseAppDir()
  const revs = execFileSync('git', ['-C', REPO, 'rev-list', `${BASE_COMMIT}..HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean) // NOSONAR: a developer's tool, run from their own PATH
  const hashes = new Set()
  for (const f of walkFiles(appDir, (p) => p.endsWith('.vue'))) {
    const rel = relative(appDir, f)
    if (existsSync(join(baseDir, rel))) continue
    const sources = [readFileSync(f, 'utf8')]
    for (const rev of revs) {
      try {
        sources.push(execFileSync('git', ['-C', REPO, 'show', `${rev}:client/app/${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] })) // NOSONAR: a developer's tool, run from their own PATH
      } catch {
        // not in that commit
      }
    }
    for (const src of sources) hashes.add(createHash('sha256').update(rel + src).digest('hex').slice(0, 8))
  }
  return hashes
}

// The verified SVG-fill class rules, from the template check of every component.
function verifiedRules() {
  const baseDir = baseAppDir()
  const usage = buildUsage(appDir)
  let others = null
  const out = []
  for (const f of walkFiles(appDir, (p) => p.endsWith('.vue'))) {
    const rel = relative(appDir, f)
    const baseFile = join(baseDir, rel)
    if (!existsSync(baseFile)) continue
    const compiled = hasStyle(f) ? vueStyleBlocks(f) : []
    const r = checkTemplate({ file: f, baseFile, tokens, usage, styleBlocks: styleBlocksOf(f, compiled, tokens), others: () => (others ||= collectOthers(appDir, tokens, f)) })
    out.push(...r.verified)
  }
  return out
}

// Which component file each scope hash in the stylesheets belongs to, so that a
// rule is compared with the same component's rule and never another's. The
// working build is of a committed tree that may have moved on: every version
// since BASE counts.
function hashFiles() {
  const revs = execFileSync('git', ['-C', REPO, 'rev-list', `${BASE_COMMIT}..HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean) // NOSONAR: a developer's tool, run from their own PATH
  return { base: scopeHashes([baseAppDir()]), work: scopeHashes([appDir, ...revs.map(appDirAt)]) }
}

const r = compareSheets({ base, work, tokens, baseEntry, verified: verifiedRules(), newHashes: newComponentHashes(), hashFiles: hashFiles() })

const count = (list) => list.reduce((n, f) => n + flatten(f.css).length, 0)
console.log(`BASE: ${count(base)} declarations in ${base.length} css files`)
console.log(`work: ${count(work)} declarations in ${work.length} css files`)
for (const a of r.additions) console.log('addition (not a difference): ' + a)
for (const n of r.notes) console.log('note: ' + n)
r.differences.slice(0, max).forEach((l) => console.log(l))
if (r.differences.length > max) console.log(`... and ${r.differences.length - max} more`)
if (r.differences.length) {
  console.log(`\n${r.differences.length} difference(s)`)
  process.exit(1)
}
console.log('build CSS means the same as BASE: 0 differences')
