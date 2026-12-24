// Shared pieces of the classic-look proof: where things live, how stylesheets
// are compiled, and how two compiled stylesheets are compared.
//
// The comparison works on a flat, ordered list of "entries" (one per
// declaration, plus one per statement at-rule such as @import). Each entry
// remembers the at-rule context and selector it sits in. Values are
// canonicalised so that notation differences (#abc / #aabbcc / rgb(), .5 /
// 0.5, spacing) never count, but nothing is ever re-ordered.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const sass = require('sass')
const postcss = require('postcss')
const valueParser = require('postcss-value-parser')
const { parse: parseSfc } = require('@vue/compiler-sfc')

// The commit every proof compares with. A refactor is proven against the commit
// just before it: THEME_PROOF_BASE=<commit>.
// The default is the commit the conversion to tokens was proven against; it is
// only a useful base for comparing the conversion itself (see README.md).
export const DEFAULT_BASE_COMMIT = 'c17a1c469'
export const BASE_COMMIT = process.env.THEME_PROOF_BASE || DEFAULT_BASE_COMMIT
export const CLIENT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const REPO = resolve(CLIENT, '..')
export const NODE_MODULES = join(CLIENT, 'node_modules')
// Everything the proof keeps outside the repository: the BASE source copy, the
// cached BASE compilations and the two static builds. Override with
// THEME_PROOF_DIR to share one place between worktrees.
export const PROOF_DIR = process.env.THEME_PROOF_DIR || join(tmpdir(), 'restarters-theme-proof')
export const GLOBAL_ENTRY = 'assets/css/restarters.scss'
export const TOKENS_FILE = 'assets/css/_tokens.scss'

const NAMED = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'named-colours.json'), 'utf8'))
// Cached BASE entries are only valid for the canonicaliser that made them.
const CANON_VERSION = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 10)
const SASS_VERSION = sass.info.split('\n')[1] || 'sass'

// ---------------------------------------------------------------- BASE source

export function baseCommitReachable() {
  try {
    execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${BASE_COMMIT}^{commit}`], { stdio: 'ignore' }) // NOSONAR: a developer's tool, run from their own PATH
    return true
  } catch {
    return false
  }
}

// A copy of client/app at BASE, laid out like the real tree so relative
// @use / @import resolve exactly as they do in the build.
export function baseAppDir() {
  return appDirAt(BASE_COMMIT)
}

// The same for any commit.
export function appDirAt(commit) {
  const root = join(PROOF_DIR, 'cache', `src-${commit}`)
  const app = join(root, 'client', 'app')
  const marker = join(root, `.extracted-${commit}`)
  if (!existsSync(marker)) {
    mkdirSync(root, { recursive: true })
    const tar = execFileSync('git', ['-C', REPO, 'archive', commit, 'client/app'], { maxBuffer: 1 << 28 }) // NOSONAR: a developer's tool, run from their own PATH
    const r = spawnSync('tar', ['-x', '-C', root], { input: tar }) // NOSONAR: a developer's tool, run from their own PATH
    if (r.status !== 0) throw new Error('could not extract source of ' + commit + ': ' + r.stderr)
    writeFileSync(marker, '')
  }
  return app
}

// Vue's scope id of a component is sha256(path relative to app/ + source),
// eight hex digits. Returns Map hash -> path relative to app/ for every .vue
// file under each of the given app directories (several, when a build may have
// been made from any of a few versions of the tree).
export function scopeHashes(appDirs) {
  const out = new Map()
  for (const appDir of appDirs) {
    for (const f of walkFiles(appDir, (p) => p.endsWith('.vue'))) {
      const rel = relative(appDir, f)
      out.set(createHash('sha256').update(rel + readFileSync(f, 'utf8')).digest('hex').slice(0, 8), rel)
    }
  }
  return out
}

// ------------------------------------------------------------------- compiling

const sassOptions = {
  style: 'expanded',
  loadPaths: [NODE_MODULES],
  logger: sass.Logger.silent,
  quietDeps: true,
}

export function compileScssFile(file) {
  return sass.compile(file, sassOptions).css
}

export function compileScssString(source, file) {
  return sass.compileString(source, { ...sassOptions, url: pathToFileURL(file) }).css
}

// The compiled CSS of every <style> block of a .vue file, in order. Scoping is
// left out on purpose: the data-v hash changes with the file's text, and :deep()
// is compared as written.
export function vueStyleBlocks(file) {
  const source = readFileSync(file, 'utf8')
  const { descriptor, errors } = parseSfc(source, { filename: file })
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`)
  return descriptor.styles.map((s, i) => {
    const lang = s.lang || 'css'
    // The content of an external file is not in the block, so it could not be compared.
    if (s.src) throw new Error(`${file}: <style> block ${i + 1} uses src="${s.src}", which the proof cannot read`)
    if (lang === 'css') return s.content
    if (lang === 'scss') return compileScssString(s.content, file)
    throw new Error(`${file}: <style> block ${i + 1} uses lang="${lang}", which the proof cannot compile`)
  })
}

// How each <style> block is attached: scoped, module, src and lang. Scoping
// decides which elements a rule reaches, so it is part of what must not change
// even though it never shows in the compiled CSS text.
export function vueStyleAttrs(file) {
  const { descriptor, errors } = parseSfc(readFileSync(file, 'utf8'), { filename: file })
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`)
  return descriptor.styles.map((s) => ({
    lang: s.lang || 'css',
    scoped: !!s.scoped,
    module: s.module ? (s.module === true ? true : String(s.module.name ?? s.module)) : false,
    src: s.src || false,
  }))
}

export function describeAttrs(a) {
  const parts = []
  if (a.scoped) parts.push('scoped')
  if (a.module) parts.push(a.module === true ? 'module' : `module="${a.module}"`)
  if (a.src) parts.push(`src="${a.src}"`)
  parts.push(`lang="${a.lang}"`)
  return parts.filter((x) => !(x === 'lang="css"')).join(' ') || '(none)'
}

export function hasStyle(file) {
  return /<style[\s>]/.test(readFileSync(file, 'utf8'))
}

// By character code, so the order is the same on every machine.
export const byText = (a, b) => {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export function walkFiles(dir, test, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walkFiles(p, test, out)
    else if (test(p)) out.push(p)
  }
  return out.sort(byText)
}

// ---------------------------------------------------------------- canonicalise

function hex2(n) {
  return n.toString(16).padStart(2, '0')
}

function canonNumber(text) {
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return text
  const n = parseFloat(text)
  return Object.is(n, -0) ? '0' : String(n)
}

function colourText(r, g, b, a) {
  const c = (x) => Math.max(0, Math.min(255, Math.round(x)))
  const alpha = Math.max(0, Math.min(1, a))
  if (alpha === 1) return '#' + hex2(c(r)) + hex2(c(g)) + hex2(c(b))
  return `rgba(${c(r)}, ${c(g)}, ${c(b)}, ${canonNumber(String(Math.round(alpha * 1000) / 1000))})`
}

function hexToCanon(word) {
  let h = word.slice(1).toLowerCase()
  if (!/^[0-9a-f]+$/.test(h)) return null
  if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('')
  if (h.length !== 6 && h.length !== 8) return null
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
  return colourText(r, g, b, a)
}

function hslToRgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360
  if (s === 0) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t) => {
    t = (t + 1) % 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255]
}

// rgb()/rgba()/hsl()/hsla() with plain numeric arguments, in comma or space
// syntax; anything with var() or calc() inside is left alone.
function colourFunction(node) {
  const name = node.value.toLowerCase()
  if (!['rgb', 'rgba', 'hsl', 'hsla'].includes(name)) return null
  const args = []
  for (const n of node.nodes) {
    if (n.type === 'space' || n.type === 'comment') continue
    if (n.type === 'div') continue
    if (n.type !== 'word') return null
    args.push(n.value)
  }
  if (args.length < 3 || args.length > 4) return null
  const num = (s, pctScale = 1) => {
    const u = valueParser.unit(s)
    if (!u || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(u.number)) return NaN
    const v = parseFloat(u.number)
    if (u.unit === '%') return (v / 100) * pctScale
    if (u.unit === '' || u.unit === 'deg') return v
    return NaN
  }
  const alpha = args.length === 4 ? num(args[3], 1) : 1
  let rgb
  if (name.startsWith('rgb')) rgb = [num(args[0], 255), num(args[1], 255), num(args[2], 255)]
  else {
    const s = num(args[1], 1)
    const l = num(args[2], 1)
    // Plain numbers in s and l are percentages without the sign in the legacy syntax.
    const sv = args[1].endsWith('%') ? s : s / 100
    const lv = args[2].endsWith('%') ? l : l / 100
    rgb = hslToRgb(num(args[0]), sv, lv)
  }
  if ([...rgb, alpha].some(Number.isNaN)) return null
  return colourText(rgb[0], rgb[1], rgb[2], alpha)
}

export function canonValue(value) {
  const parsed = valueParser(value)
  parsed.walk((node) => {
    switch (node.type) {
      case 'word': {
        const w = node.value
        if (w[0] === '#') {
          const c = hexToCanon(w)
          if (c) node.value = c
          return
        }
        const named = NAMED[w.toLowerCase()]
        if (named) {
          node.value = colourText(named[0], named[1], named[2], 1)
          return
        }
        if (w.toLowerCase() === 'transparent') {
          node.value = 'rgba(0, 0, 0, 0)'
          return
        }
        const u = valueParser.unit(w)
        if (u) node.value = canonNumber(u.number) + u.unit
        return
      }
      case 'function': {
        node.before = ''
        node.after = ''
        const lower = node.value.toLowerCase()
        if (lower === 'url') {
          for (const n of node.nodes) if (n.type === 'string') n.quote = '"'
          return false
        }
        const c = colourFunction(node)
        if (c) {
          node.type = 'word'
          node.value = c
          delete node.nodes
          return false
        }
        return
      }
      case 'div':
        node.before = ''
        node.after = node.value === ',' ? ' ' : ''
        return
      case 'space':
        node.value = ' '
        return
      case 'string':
        node.quote = '"'
        return
    }
  })
  return valueParser.stringify(parsed.nodes).trim()
}


// Declaration-aware canonical form. A box-shadow written with two or three
// lengths means the same as one with four (blur and spread default to 0), so
// the short forms are padded: `5px 5px #222` and `5px 5px 0 0 #222` are one
// shadow, which lets a single composite token stand for either spelling.
export function canonDecl(prop, value) {
  const v = canonValue(value)
  if (prop.toLowerCase() !== 'box-shadow') return v
  const shadows = splitTop(v, ',').map((sh) => {
    const parts = splitTop(sh, ' ').filter(Boolean)
    const isLen = (x) => /^[+-]?(\d+\.?\d*|\.\d+)(px|r?em|%)?$/.test(x)
    const idx = parts.map((x, i) => (isLen(x) ? i : -1)).filter((i) => i >= 0)
    if (idx.length < 2 || idx.length > 4 || idx.some((i, k) => k > 0 && i !== idx[k - 1] + 1)) return sh
    const lens = idx.map((i) => (parseFloat(parts[i]) === 0 ? '0' : parts[i]))
    while (lens.length < 4) lens.push('0')
    parts.splice(idx[0], idx.length, ...lens)
    return parts.join(' ')
  })
  return shadows.join(', ')
}

function splitTop(text, sep) {
  const out = []
  let d = 0
  let cur = ''
  for (const ch of text) {
    if (ch === '(') d++
    if (ch === ')') d--
    if (ch === sep && d === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return sep === ',' ? out.map((x) => x.trim()) : out
}

export function canonSelector(sel) {
  return sel.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/\s*>\s*/g, ' > ').trim()
}

function canonParams(p) {
  return p.replace(/'([^'"]*)'/g, '"$1"').replace(/\s+/g, ' ').replace(/\s*:\s*/g, ': ').replace(/\s*,\s*/g, ', ').trim()
}

// ----------------------------------------------------------------------- tokens

// Replace every var(--rs-x[, fallback]) with the token's classic value. The
// fallback is ignored. Returns the new text and the names that have no definition.
export function resolveTokens(value, tokens, depth = 0) {
  const missing = []
  let out = ''
  let i = 0
  while (i < value.length) {
    const j = value.indexOf('var(', i)
    if (j < 0) {
      out += value.slice(i)
      break
    }
    // Skip names like "somevar(" that merely end in var.
    if (j > 0 && /[\w-]/.test(value[j - 1])) {
      out += value.slice(i, j + 4)
      i = j + 4
      continue
    }
    out += value.slice(i, j)
    // Find the matching close paren.
    let d = 1
    let k = j + 4
    let q = ''
    for (; k < value.length && d > 0; k++) {
      const ch = value[k]
      if (q) {
        if (ch === q) q = ''
      } else if (ch === '"' || ch === "'") q = ch
      else if (ch === '(') d++
      else if (ch === ')') d--
    }
    const inner = value.slice(j + 4, k - 1)
    const comma = inner.indexOf(',')
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim()
    if (name.startsWith('--rs-')) {
      if (Object.hasOwn(tokens, name) && depth < 20) {
        const r = resolveTokens(tokens[name], tokens, depth + 1)
        missing.push(...r.missing)
        out += r.value
      } else {
        missing.push(name)
        out += value.slice(j, k)
      }
    } else {
      // Not ours (var(--bs-x, #0394a6)): keep, but resolve tokens inside the fallback.
      const r = resolveTokens(inner, tokens, depth)
      missing.push(...r.missing)
      out += 'var(' + r.value + ')'
    }
    i = k
  }
  return { value: out, missing }
}

export function flattenTokens(css) {
  const tokens = {}
  postcss.parse(css).walkRules((rule) => {
    if (canonSelector(rule.selector) !== ':root') return
    rule.each((n) => {
      if (n.type === 'decl' && n.prop.startsWith('--rs-')) tokens[n.prop] = n.value.trim()
    })
  })
  return tokens
}

// Faults inside the token file itself: a --rs-* property declared outside the
// one top-level :root block, or declared twice (loadTokens keeps the last).
export function tokenFileProblems(appDir) {
  const file = join(appDir, TOKENS_FILE)
  if (!existsSync(file)) return []
  const seen = new Set()
  const problems = []
  for (const e of flatten(compileScssFile(file))) {
    if (!e.prop.startsWith('--rs-')) continue
    if (e.ctx.length || e.sel !== ':root') problems.push(`${e.prop} is declared in ${e.ctx.join(' > ') || e.sel}, not in the top-level :root block`)
    else if (seen.has(e.prop)) problems.push(`${e.prop} is declared twice`)
    seen.add(e.prop)
  }
  return problems
}

export function loadTokens(appDir) {
  const file = join(appDir, TOKENS_FILE)
  if (!existsSync(file)) return {}
  return flattenTokens(compileScssFile(file))
}

// ------------------------------------------------------------------- flattening

// css text -> ordered entries { ctx, sel, prop, val, imp }
export function flatten(css) {
  const entries = []
  // rid numbers the rules in document order, so that the declarations of one
  // rule can be told from those of the next rule with the same selector.
  let rid = 0
  const walk = (container, ctx, sel) => {
    container.each((n) => {
      if (n.type === 'decl') {
        entries.push({ ctx, sel, prop: n.prop, val: canonDecl(n.prop, n.value), imp: !!n.important, rid })
      } else if (n.type === 'rule') {
        rid++
        walk(n, ctx, canonSelector(n.selector))
      } else if (n.type === 'atrule') {
        const text = `@${n.name} ${canonParams(n.params)}`.trim()
        // A block at-rule that holds declarations itself (@font-face, @page) is a
        // rule of its own: without its own number, thirty @font-face blocks in a
        // row would count as one rule, and dropping one would drop them all.
        if (n.nodes) {
          rid++
          walk(n, [...ctx, text], sel)
        }
        else entries.push({ ctx, sel, prop: `@${n.name}`, val: canonParams(n.params), imp: false, rid: ++rid })
      }
    })
  }
  walk(postcss.parse(css), [], '')
  return entries
}

export const keyOf = (e) => `${e.ctx.join(' > ')}\u0001${e.sel}\u0001${e.prop}\u0001${e.val}\u0001${e.imp ? '!' : ''}`
const where = (e) => [e.ctx.length ? e.ctx.join(' > ') : '-', e.sel || '-']

// Rules whose every selector starts at html[data-rs-custom] or html[data-rs-theme...]
// apply only when the page carries that attribute, which the classic page never
// does, so they can neither match nor change it. The attribute anywhere else in a
// selector (or in a :is() list) gives no such guarantee and is not exempted.
const LOOK_SCOPE = /^html\[data-rs-(?:custom\]|theme(?:\]|[=~|^$*]))/
export function isLookScoped(sel) {
  if (!sel) return false
  const parts = []
  let depth = 0
  let from = 0
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) {
      parts.push(sel.slice(from, i))
      from = i + 1
    }
  }
  parts.push(sel.slice(from))
  return parts.every((p) => LOOK_SCOPE.test(p.trim()))
}

// The entries of a working stylesheet after the substitutions that make it
// comparable with BASE: tokens resolved, and --bs-* re-declarations that equal
// BASE's value dropped.
//
// A --rs-* declaration changes every var(--rs-x) that is rendered inside its
// selector, which the resolved comparison cannot see. So the only one that may
// appear is the token file's own: once, in a bare :root block, with the value
// _tokens.scss gives it (`tokensRoot`). Anywhere else it is reported.
export function prepareWorking(entries, tokens, baseEntries, { tokensRoot = false, fontUse = null, baseFonts = null } = {}) {
  entries = entries.filter((e) => !isLookScoped(e.sel))
  entries = dropNewFontFaces(entries, tokens, fontUse || fontFamilyUse(entries, tokens), baseFonts || fontFacesOf(baseEntries))
  const problems = []
  const baseRoot = computedRoot(baseEntries)
  const seen = new Set()
  const out = []
  for (const e of entries) {
    if (e.prop.startsWith('--rs-')) {
      const own =
        tokensRoot &&
        e.ctx.length === 0 &&
        e.sel === ':root' &&
        Object.hasOwn(tokens, e.prop) &&
        !seen.has(e.prop) &&
        e.val === canonDecl(e.prop, tokens[e.prop])
      seen.add(e.prop)
      if (!own) problems.push({ e, text: `redefines ${e.prop}: a --rs-* property may be declared only once, in the :root block of _tokens.scss` })
      continue
    }
    const r = resolveTokens(e.val, tokens)
    for (const m of r.missing) problems.push({ e, text: `undefined token ${m}` })
    const entry = { ...e, val: canonDecl(e.prop, r.value) }
    if (e.prop.startsWith('--bs-') && e.sel === ':root' && e.ctx.length === 0) {
      const same = baseRoot.has(e.prop) && baseRoot.resolve(entry.val) === baseRoot.resolve(baseRoot.get(e.prop))
      if (same) continue
      entry.baseValue = baseRoot.has(e.prop) ? baseRoot.get(e.prop) : undefined
    }
    out.push(entry)
  }
  return { entries: out, problems }
}

// A font a stylesheet newly defines (@font-face) is an addition, not a change,
// as long as nothing the classic page can match names it: the family is not in
// any font-family/font value outside the look scopes (nor in a token's classic
// value) and BASE did not define it.
const familyNames = (val) => val.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').toLowerCase()).filter(Boolean)
const isFontFace = (e) => e.ctx.length === 1 && /^@font-face\b/.test(e.ctx[0])

// Every family named by a declaration outside @font-face (look-scoped rules already removed).
export function fontFamilyUse(entries, tokens = {}) {
  const used = new Set()
  for (const e of entries) {
    if (isFontFace(e) || !/^(font-family|font)$/.test(e.prop)) continue
    for (const f of familyNames(e.val)) used.add(f)
  }
  for (const v of Object.values(tokens)) for (const f of familyNames(v)) used.add(f)
  // `font` shorthand carries a size before the family; every word counts as a possible name.
  for (const e of entries) if (e.prop === 'font' && !isFontFace(e)) for (const w of e.val.toLowerCase().split(/[\s,"']+/)) used.add(w)
  return used
}

export function fontFacesOf(entries) {
  const out = new Set()
  for (const e of entries || []) if (isFontFace(e) && e.prop === 'font-family') for (const f of familyNames(e.val)) out.add(f)
  return out
}

function dropNewFontFaces(entries, tokens, used, baseFonts) {
  const drop = new Set()
  for (const e of entries) {
    if (!isFontFace(e) || e.prop !== 'font-family') continue
    const names = familyNames(e.val)
    if (names.every((f) => !used.has(f) && !baseFonts.has(f))) drop.add(e.rid)
  }
  return drop.size ? entries.filter((e) => !(isFontFace(e) && drop.has(e.rid))) : entries
}

// Bootstrap's :root custom properties, with a resolver for var(--bs-*) chains.
export function computedRoot(entries) {
  const map = new Map()
  for (const e of entries) {
    if (e.ctx.length === 0 && e.sel === ':root, [data-bs-theme=light]' && e.prop.startsWith('--')) map.set(e.prop, e.val)
  }
  const resolve = (v, depth = 0) => {
    if (depth > 20) return v
    return v.replace(/var\((--[\w-]+)(?:\s*,[^)]*)?\)/g, (m, n) => (map.has(n) ? resolve(map.get(n), depth + 1) : m))
  }
  return { has: (p) => map.has(p), get: (p) => map.get(p), resolve, map }
}

// ------------------------------------------------------------------------ diff

// Ordered difference of two entry lists (Myers), after trimming the common
// head and tail. Returns [{ type: 'del'|'ins', e }] in document order.
export function diffEntries(base, work) {
  const a = base.map(keyOf)
  const b = work.map(keyOf)
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let ea = a.length
  let eb = b.length
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--
    eb--
  }
  const A = a.slice(s, ea)
  const B = b.slice(s, eb)
  const ops = myers(A, B)
  return ops.map((o) => (o.type === 'del' ? { type: 'del', e: base[s + o.i], pos: s + o.i + 1 } : { type: 'ins', e: work[s + o.j], pos: s + o.j + 1 }))
}

function myers(A, B) {
  const n = A.length
  const m = B.length
  if (n === 0) return B.map((_, j) => ({ type: 'ins', j }))
  if (m === 0) return A.map((_, i) => ({ type: 'del', i }))
  const max = Math.min(n + m, 4000)
  const off = max + 1
  let v = new Int32Array(2 * max + 3)
  const trace = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && A[x] === B[y]) {
        x++
        y++
      }
      v[off + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) {
    // Too different to align: report everything that is not in the other list.
    const inB = new Set(B)
    const inA = new Set(A)
    return [
      ...A.flatMap((x, i) => (inB.has(x) ? [] : [{ type: 'del', i }])),
      ...B.flatMap((x, j) => (inA.has(x) ? [] : [{ type: 'ins', j }])),
    ]
  }
  const ops = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const vv = trace[d]
    const k = x - y
    const prevK = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]) ? k + 1 : k - 1
    const prevX = vv[off + prevK]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      x--
      y--
    }
    if (x === prevX) ops.push({ type: 'ins', j: prevY })
    else ops.push({ type: 'del', i: prevX })
    x = prevX
    y = prevY
  }
  return ops.reverse()
}

// Turn diff operations into printable lines:
// at-rule | selector | property | base -> working
export function describeDiff(ops, file) {
  const lines = []
  const used = new Set()
  const moved = new Map() // del idx -> ins that holds the very same declaration elsewhere
  const dels = ops.map((o, idx) => ({ o, idx })).filter((x) => x.o.type === 'del')
  const ins = ops.map((o, idx) => ({ o, idx })).filter((x) => x.o.type === 'ins')
  const pairs = new Map()
  // A declaration that is deleted in one place and inserted unchanged in another
  // was moved or reordered; printing "x -> x" for it would say nothing.
  for (const d of dels) {
    const hit = ins.find((i) => !used.has(i.idx) && keyOf(i.o.e) === keyOf(d.o.e))
    if (hit) {
      used.add(hit.idx)
      moved.set(d.idx, hit)
    }
  }
  for (const d of dels) {
    if (moved.has(d.idx)) continue
    const hit = ins.find((i) => !used.has(i.idx) && keyHead(i.o.e) === keyHead(d.o.e))
    if (hit) {
      used.add(hit.idx)
      pairs.set(d.idx, hit)
    }
  }
  ops.forEach((o, idx) => {
    const fmt = (e) => (e ? e.val + (e.imp ? ' !important' : '') : '(absent)')
    if (o.type === 'del') {
      const [at, sel] = where(o.e)
      const mv = moved.get(idx)
      if (mv) {
        const pos = o.pos && mv.o.pos ? ` (declaration ${o.pos} -> ${mv.o.pos} in the stylesheet)` : ''
        lines.push({ idx, text: `${file} | ${at} | ${sel} | ${o.e.prop} | moved/reordered: ${fmt(o.e)}${pos}` })
        return
      }
      const hit = pairs.get(idx)
      lines.push({ idx, text: `${file} | ${at} | ${sel} | ${o.e.prop} | ${fmt(o.e)} -> ${hit ? fmt(hit.o.e) : '(absent)'}` })
    } else if (!used.has(idx)) {
      const [at, sel] = where(o.e)
      const was = o.e.baseValue !== undefined ? o.e.baseValue : '(absent)'
      lines.push({ idx, text: `${file} | ${at} | ${sel} | ${o.e.prop} | ${was} -> ${fmt(o.e)}` })
    }
  })
  return lines.sort((x, y) => x.idx - y.idx).map((l) => l.text)
}

const keyHead = (e) => `${e.ctx.join(' > ')}\u0001${e.sel}\u0001${e.prop}`

// ---------------------------------------------------------------- BASE caching

// BASE never changes, so its compiled and flattened entries are cached by BASE
// path and Sass version.
export function cachedBase(relPath, compute) {
  const dir = join(PROOF_DIR, 'cache', 'compiled')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, createHash('sha256').update(`${BASE_COMMIT}:${SASS_VERSION}:${CANON_VERSION}:${relPath}`).digest('hex') + '.json')
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  const value = compute()
  writeFileSync(file, JSON.stringify(value))
  return value
}

export { relative }

// Every canonical declaration value BASE compiles to (global stylesheet and all
// component blocks), joined for substring lookups. Used to prove that a token's
// classic value is a literal BASE really contains.
export function baseValueText(baseDir = baseAppDir()) {
  const parts = []
  const global = cachedBase('global', () => flatten(compileScssFile(join(baseDir, GLOBAL_ENTRY))))
  for (const e of global) parts.push(e.val)
  const appDir = baseDir
  for (const f of walkFiles(appDir, (p) => p.endsWith('.vue') && hasStyle(p))) {
    const rel = relative(appDir, f)
    for (const block of cachedBase(`vue:${rel}`, () => vueStyleBlocks(f).map(flatten))) for (const e of block) parts.push(e.val)
  }
  return '\u0000' + parts.join('\u0000') + '\u0000'
}

// Tokens whose classic value does not occur in BASE's compiled CSS.
export function tokensNotInBase(tokens, baseText) {
  const bad = []
  for (const [name, value] of Object.entries(tokens)) {
    const isShadow = name.startsWith('--rs-shadow-')
    const canon = canonDecl(isShadow ? 'box-shadow' : name, value)
    // Bare comma-channel twins (34, 34, 34) occur inside rgba(...) or as a Bootstrap -rgb value.
    if (!baseText.includes(canon)) bad.push(`${name}: ${value}`)
  }
  return bad
}
