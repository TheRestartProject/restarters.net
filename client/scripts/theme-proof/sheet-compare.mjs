// Compares the compiled CSS of two builds by what it means, not how it is spelled.
//
// A minifier splits and merges rules differently once values are var() (it can
// only merge declarations whose text is equal), so the text of BASE's CSS and of
// the working CSS differs without a single pixel changing. What is compared:
//
//   1. Every selector list is split into single selectors. Per (at-rule
//      context, single selector) the declarations are expanded into longhands
//      (border and its side/width/style/colour forms; margin and padding) and
//      each longhand keeps the value that wins inside the rule, with !important.
//   2. Per unit, (context, selector, longhand): the set of values and
//      importances that any rule gives. Different sets are a difference. A unit
//      is the component file a scoped rule belongs to (found from its scope
//      hash, so a rule moved to another component is a different rule and two
//      components never share a value), or, for a rule without a scope hash,
//      the stylesheet it is in. Nothing is pooled across units.
//   3. In every unit: the winning value per (context, selector, longhand) after
//      every rule with that selector has been applied in order.
//   4. Order: two entries of a unit that set the same longhand and swapped
//      places. A swap matters only when both have the same specificity and
//      importance and give different values; those are listed as differences,
//      the rest only counted.
//   5. Shorthands the expansion does not model (animation, background, font,
//      flex, transition ...) are keyed by their own name, so a shorthand and
//      its longhand look independent. Their order is therefore compared: for
//      every selector, each pair (shorthand, a longhand it resets) keeps the
//      order it has in BASE, whether in one rule or across rules.
//
// Notation that never changes a pixel is canonicalised: colours (to the
// channel; alpha to 8 bits, the precision a browser keeps), font-weight
// keywords, font-family quoting, the scope hash in @keyframes names.
//
// Additions are not differences, and are listed apart: rules scoped to a look
// (a page that never carries the attribute), the verified SVG-fill class rules
// of the template check, and rules of a brand-new component (a selector BASE
// never had, carrying the scope attribute of a component file BASE does not
// have: it cannot restyle old markup).
import { createRequire } from 'node:module'
import { byText, canonDecl, flatten, fontFacesOf, fontFamilyUse, isLookScoped, prepareWorking } from './lib.mjs'
import { cmp, specificity, splitList } from './selectors.mjs'

const require = createRequire(import.meta.url)
const valueParser = require('postcss-value-parser')

// ------------------------------------------------------------------ notation

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong'])

function canonFamily(val) {
  return val
    .split(',')
    .map((f) => {
      f = f.trim()
      const q = /^(["'])(.*)\1$/.exec(f)
      if (q) return `"${q[2]}"`
      // An unquoted name is a sequence of identifiers; quoted it is the same family.
      return GENERIC_FAMILIES.has(f.toLowerCase()) ? f.toLowerCase() : `"${f.replace(/\s+/g, ' ')}"`
    })
    .join(', ')
}

// Alpha is stored in 8 bits: 0.749 and 0.75 are both 191.
const alpha8 = (val) =>
  val.replace(/rgba\(\s*([^,()]+),\s*([^,()]+),\s*([^,()]+),\s*([^,()]+)\)/g, (m, r, g, b, a) => {
    const n = Number(a)
    return Number.isNaN(n) ? m : `rgba(${r}, ${g}, ${b}, ${Math.round(Math.min(Math.max(n, 0), 1) * 255)}/255)`
  })

const WEIGHTS = { normal: '400', bold: '700' }

export function canonLate(prop, val) {
  let v = val
  if (prop === 'font-weight') v = WEIGHTS[v.toLowerCase()] || v
  else if (prop === 'font-family') v = canonFamily(v)
  return alpha8(v)
}

// ---------------------------------------------------------------- longhands

const SIDES = ['top', 'right', 'bottom', 'left']
const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset'])
const WIDTH_WORDS = new Set(['thin', 'medium', 'thick'])
const GLOBALS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer'])

function topLevelTokens(val) {
  const nodes = valueParser(val).nodes.filter((n) => n.type !== 'space' && n.type !== 'comment')
  // A comma or slash means a value this expansion does not model.
  if (nodes.some((n) => n.type === 'div')) return null
  return nodes.map((n) => valueParser.stringify(n))
}

const isLength = (t) => /^[+-]?(\d+\.?\d*|\.\d+)([a-z%]*)$/i.test(t) || /^calc\(/i.test(t)
const hasVar = (t) => /\bvar\(/.test(t)

// The 1-4 value box syntax (top right bottom left).
function box(toks) {
  const [a, b = a, c = a, d = b] = toks
  return [a, b, c, d]
}

// Expands a declaration to [longhand, value] pairs. A shorthand the proof does
// not understand is returned as it is, so it still compares (as itself).
export function expand(prop, val) {
  const toks = topLevelTokens(val)
  if (!toks || toks.length === 0) return [[prop, val]]
  if (toks.length === 1 && GLOBALS.has(toks[0].toLowerCase())) {
    if (prop === 'border') return SIDES.flatMap((s) => ['width', 'style', 'color'].map((k) => [`border-${s}-${k}`, toks[0]]))
    if (/^border-(top|right|bottom|left)$/.test(prop)) return ['width', 'style', 'color'].map((k) => [`${prop}-${k}`, toks[0]])
    if (['border-width', 'border-style', 'border-color'].includes(prop)) return SIDES.map((s) => [`border-${s}-${prop.slice(7)}`, toks[0]])
    if (prop === 'margin' || prop === 'padding') return SIDES.map((s) => [`${prop}-${s}`, toks[0]])
    return [[prop, val]]
  }
  if (prop === 'margin' || prop === 'padding') {
    if (toks.length > 4) return [[prop, val]]
    return box(toks).map((t, i) => [`${prop}-${SIDES[i]}`, t])
  }
  if (['border-width', 'border-style', 'border-color'].includes(prop)) {
    if (toks.length > 4) return [[prop, val]]
    return box(toks).map((t, i) => [`border-${SIDES[i]}-${prop.slice(7)}`, t])
  }
  const side = /^border-(top|right|bottom|left)$/.exec(prop)
  if (prop === 'border' || side) {
    if (toks.length > 3 || toks.some(hasVar)) return [[prop, val]]
    let width = 'medium'
    let style = 'none'
    let colour = 'currentcolor'
    const seen = new Set()
    for (const t of toks) {
      const kind = BORDER_STYLES.has(t.toLowerCase()) ? 'style' : WIDTH_WORDS.has(t.toLowerCase()) || isLength(t) ? 'width' : 'colour'
      if (seen.has(kind)) return [[prop, val]]
      seen.add(kind)
      if (kind === 'style') style = t.toLowerCase()
      else if (kind === 'width') width = t
      else colour = t
    }
    const sides = side ? [side[1]] : SIDES
    return sides.flatMap((s) => [
      [`border-${s}-width`, width],
      [`border-${s}-style`, style],
      [`border-${s}-color`, colour],
    ])
  }
  return [[prop, val]]
}

// What wins inside one rule, per longhand: later beats earlier, but an
// !important declaration beats any that is not.
function winners(decls) {
  const out = new Map()
  const seq = []
  for (const d of decls) {
    const lhs = expand(d.prop, d.val)
    // A declaration the expansion left as it was keeps its place in the sequence.
    if (lhs.length === 1 && lhs[0][0] === d.prop) seq.push(d.prop)
    for (const [lh, v] of lhs) {
      const cur = out.get(lh)
      if (cur && cur.imp && !d.imp) continue
      out.set(lh, { val: v, imp: d.imp })
    }
  }
  return { map: out, seq }
}

// Longhands a shorthand resets that do not start with the shorthand's name.
const RESETS = {
  font: ['line-height'],
  'border-radius': [/^border-(top|bottom)-(left|right)-radius$/],
  'place-items': ['align-items', 'justify-items'],
  'place-content': ['align-content', 'justify-content'],
  'place-self': ['align-self', 'justify-self'],
  gap: ['row-gap', 'column-gap'],
  'grid-gap': ['grid-row-gap', 'grid-column-gap'],
  inset: ['top', 'right', 'bottom', 'left'],
  'flex-flow': ['flex-direction', 'flex-wrap'],
  'margin-block': ['margin-block-start', 'margin-block-end'],
  'margin-inline': ['margin-inline-start', 'margin-inline-end'],
  'padding-block': ['padding-block-start', 'padding-block-end'],
  'padding-inline': ['padding-inline-start', 'padding-inline-end'],
}

// Does `long` lose to a later `short` (or the reverse: the one coming second
// wins)? True for a shorthand and a longhand it sets, in either role.
function related(a, b) {
  const sets = (short, long) => {
    if (short === 'all') return long !== 'all'
    const strip = (x) => x.replace(/^-\w+-/, '')
    const sh = strip(short)
    const lo = strip(long)
    if (lo.startsWith(sh + '-')) return true
    return (RESETS[sh] || []).some((r) => (r instanceof RegExp ? r.test(lo) : r === lo))
  }
  return sets(a, b) || sets(b, a)
}

// ------------------------------------------------------------------- loading

const HASH = /\[data-v-([0-9a-f]+)\]/g
const KEYFRAMES = /^@(-\w+-)?keyframes /

function canonKeyframeSel(sel) {
  return sel
    .split(',')
    .map((s) => s.trim())
    .map((s) => (s === 'from' ? '0%' : s === 'to' ? '100%' : s))
    .join(', ')
}

// Names the stylesheets so that the same one has the same name on both sides.
// A stylesheet is called by its file name less the content hash (entry, EventsList).
// Where several share a name (_id_, index) they are told apart by what they hold
// (the components and selectors they contain), BASE's chunks by their contents
// and each working chunk by the BASE chunk it overlaps most; the components a
// route's chunk bundles change as components are added, the file names' hashes
// change with every edit.
function assignGroups(base, work, fileOfBase, fileOfWork) {
  const stem = (f) => f.name.replace(/(\.[^.]+)?\.css$/, '')
  const tokens = (f, fileOf) => {
    const t = new Set()
    for (const m of f.css.matchAll(/\[data-v-([0-9a-f]+)\]/g)) t.add('c:' + fileOf(m[1]))
    for (const m of f.css.matchAll(/([^{}@;]+)\{/g)) t.add('s:' + m[1].replace(/\[data-v-[0-9a-f]+\]/g, '').trim())
    return t
  }
  const jaccard = (x, y) => {
    let n = 0
    for (const v of x) if (y.has(v)) n++
    return n ? n / (x.size + y.size - n) : 0
  }
  const count = (list) => list.reduce((m, f) => m.set(stem(f), (m.get(stem(f)) || 0) + 1), new Map())
  const bc = count(base)
  const wc = count(work)
  const bg = new Map()
  const wg = new Map()
  for (const f of base) bg.set(f.name, bc.get(stem(f)) > 1 ? `${stem(f)}#${[...tokens(f, fileOfBase)].filter((t) => t.startsWith('c:')).sort(byText).join('+') || bg.size}` : stem(f))
  const used = new Set()
  const bt = new Map(base.map((f) => [f.name, tokens(f, fileOfBase)]))
  const pending = []
  for (const f of work) {
    if (bc.get(stem(f)) === 1 && wc.get(stem(f)) === 1) wg.set(f.name, stem(f))
    else {
      const t = tokens(f, fileOfWork)
      for (const g of base) if (stem(g) === stem(f)) pending.push({ f, g, score: jaccard(t, bt.get(g.name)) })
    }
  }
  pending.sort((x, y) => y.score - x.score)
  for (const { f, g, score } of pending) {
    if (wg.has(f.name) || used.has(g.name) || score === 0) continue
    wg.set(f.name, bg.get(g.name))
    used.add(g.name)
  }
  // A working stylesheet that matches no BASE one is new: its own name.
  for (const f of work) if (!wg.has(f.name)) wg.set(f.name, `new:${f.name}`)
  return { base: bg, work: wg }
}

// One stylesheet side -> rules in document order:
// { ctx, sels: [single selector], decls, scopes: [hash], file, order }.
function loadSide(files, { tokens, baseEntry, work, baseFonts, hashFiles, groups }) {
  const rules = []
  const counts = { lookScoped: 0, fontFaces: 0, problems: [] }
  const keyframeNames = new Map()
  const perFile = files.map((f) => ({ ...f, entries: flatten(f.css) }))
  // The component a scope hash belongs to; a hash nobody can place stands for itself.
  const fileOf = (h) => (hashFiles && hashFiles.get(h)) || `#${h}`
  for (const f of perFile) f.group = groups.get(f.name)
  // Keyframe names carry the component's scope hash; the animation that uses one carries it too.
  for (const f of perFile) {
    for (const e of f.entries) for (const c of e.ctx) {
      const m = /^@(?:-\w+-)?keyframes (\S+)$/.exec(c)
      if (m) keyframeNames.set(m[1], m[1].replace(/-[0-9a-f]{8}$/, ''))
    }
  }
  const renameKeyframes = (text) => {
    let out = text
    for (const [from, to] of keyframeNames) if (from !== to) out = out.split(from).join(to)
    return out
  }
  // Whether a new font is named by classic rules is a question about the whole build.
  const lookFree = work ? perFile.flatMap((f) => f.entries.filter((e) => !isLookScoped(e.sel)).map((e) => ({ ...e, val: e.val }))) : []
  const fontUse = work ? fontFamilyUse(lookFree, tokens) : null
  let order = 0
  perFile.forEach((f, fi) => {
    let entries = f.entries.map((e) => {
      const ctx = e.ctx.map(renameKeyframes)
      return { ...e, ctx, val: /^animation/.test(e.prop) ? renameKeyframes(e.val) : e.val, fileIdx: fi }
    })
    if (work) {
      const before = entries.length
      entries = entries.filter((e) => !isLookScoped(e.sel))
      counts.lookScoped += before - entries.length
      const faces = (list) => list.filter((e) => e.ctx.length === 1 && /^@font-face\b/.test(e.ctx[0])).length
      const facesBefore = faces(entries)
      const prepared = prepareWorking(entries, tokens, baseEntry, { tokensRoot: true, fontUse, baseFonts })
      entries = prepared.entries
      counts.fontFaces += facesBefore - faces(entries)
      for (const p of prepared.problems) counts.problems.push(`${p.e.ctx.join(' > ') || '-'} | ${p.e.sel || '-'} | ${p.e.prop} | ${p.text}`)
    }
    let cur = null
    for (const e of entries) {
      if (!cur || cur.rid !== e.rid || cur.fileIdx !== e.fileIdx) {
        cur = { rid: e.rid, fileIdx: e.fileIdx, ctx: e.ctx, selRaw: e.sel, decls: [], order: order++, file: f.name, group: f.group, entry: !!f.entry }
        rules.push(cur)
      }
      cur.decls.push({ prop: e.prop, val: canonLate(e.prop, e.val), imp: e.imp })
    }
  })
  for (const r of rules) {
    const kf = r.ctx.some((c) => KEYFRAMES.test(c))
    // Each single selector keeps the component its scope hash names: the hash
    // itself changes with the file's source, the file does not.
    r.sels = splitList(kf ? canonKeyframeSel(r.selRaw) : r.selRaw).map((raw) => {
      const scopes = []
      const sel = raw.replace(HASH, (m, h) => {
        scopes.push(h)
        return '[data-v]'
      })
      const unit = scopes.length ? 'c:' + [...new Set(scopes.map(fileOf))].sort(byText).join('+') : 'u:' + r.group
      return { sel, scopes, unit }
    })
    if (!r.sels.length) r.sels = [{ sel: '', scopes: [], unit: 'u:' + r.group }]
    r.scopes = r.sels.flatMap((x) => x.scopes)
  }
  return { rules, counts }
}

// rules -> Map key -> { ctx, sel, longhands: Map lh -> { alts: Set, final: {val, imp, pos} }, scopes }
function index(rules) {
  const map = new Map()
  for (const r of rules) {
    const atomic = r.ctx.some((c) => /^@(font-face|page|property|counter-style)\b/.test(c))
    const { map: w, seq } = winners(r.decls)
    for (const { sel, scopes, unit } of r.sels) {
      // Each @font-face is one thing; its declarations must not merge with the next one's.
      const key = unit + '\u0002' + r.ctx.join(' > ') + '\u0001' + sel + (atomic ? '\u0001' + [...w].map(([k, v]) => `${k}:${v.val}`).join(';') : '')
      let k = map.get(key)
      if (!k) {
        k = { key, ctx: r.ctx, sel, unit, longhands: new Map(), scopes: new Set(), atomic, seq: [] }
        map.set(key, k)
      }
      for (const h of scopes) k.scopes.add(h)
      k.seq.push(...seq)
      for (const [lh, v] of w) {
        let l = k.longhands.get(lh)
        if (!l) {
          l = { alts: new Set(), final: null }
          k.longhands.set(lh, l)
        }
        l.alts.add(`${v.val}${v.imp ? ' !important' : ''}`)
        if (!l.final || !(l.final.imp && !v.imp)) l.final = { val: v.val, imp: v.imp, pos: r.order }
      }
    }
  }
  return map
}

// --------------------------------------------------------------------- compare

// The unit is shown only where the selector alone would not say whose it is.
const where = (k) => `${k.ctx.length ? k.ctx.join(' > ') : '-'} | ${k.sel || '-'}${k.unit === 'u:entry' ? '' : ` {${k.unit.slice(2)}}`}`

// base, work: [{ name, css, entry? }]. Returns { differences, additions, notes }.
//   verified: [{ sel, prop, val }] from the template check
//   newHashes: Set of scope hashes of components BASE does not have
//   hashFiles: { base, work }: Map scope hash -> component file, for each side
//   baseEntry: BASE's flattened entry stylesheet (for Bootstrap's :root properties)
export function compareSheets({ base, work, tokens, baseEntry, verified = [], newHashes = new Set(), hashFiles = {} }) {
  const groups = assignGroups(base, work, (h) => (hashFiles.base && hashFiles.base.get(h)) || `#${h}`, (h) => (hashFiles.work && hashFiles.work.get(h)) || `#${h}`)
  const baseFonts = fontFacesOf(base.flatMap((f) => flatten(f.css)))
  const b = loadSide(base, { tokens, baseEntry, work: false, hashFiles: hashFiles.base, groups: groups.base })
  const w = loadSide(work, { tokens, baseEntry, work: true, baseFonts, hashFiles: hashFiles.work, groups: groups.work })
  const differences = []
  const additions = []
  const notes = []
  differences.push(...w.counts.problems)
  if (w.counts.fontFaces) additions.push(`${w.counts.fontFaces} declaration(s) in @font-face rules for families no classic rule names`)
  if (w.counts.lookScoped) additions.push(`${w.counts.lookScoped} declaration(s) in rules scoped to html[data-rs-custom] / html[data-rs-theme]: they cannot match a page that never carries the attribute`)

  const baseIdx = index(b.rules)
  const workIdx = index(w.rules)
  const baseSels = new Set([...baseIdx.values()].map((k) => k.sel))
  const verifiedKeys = new Map(verified.map((v) => [`${v.sel}\u0001${v.prop}`, v.val]))
  const addedByKind = { svg: [], component: [] }

  // 2. Per unit: the set of values per longhand.
  for (const [key, bk] of baseIdx) {
    const wk = workIdx.get(key)
    if (!wk) {
      for (const [lh, l] of bk.longhands) differences.push(`${where(bk)} | ${lh} | ${[...l.alts].join(' / ')} -> (rule gone)`)
      if (!bk.longhands.size) differences.push(`${where(bk)} | - | (empty rule) -> (rule gone)`)
      continue
    }
    for (const [lh, l] of bk.longhands) {
      const wl = wk.longhands.get(lh)
      const was = [...l.alts].sort(byText).join(' / ')
      const now = wl ? [...wl.alts].sort(byText).join(' / ') : '(absent)'
      if (was !== now) differences.push(`${where(bk)} | ${lh} | ${was} -> ${now}`)
    }
    for (const [lh, wl] of wk.longhands) if (!bk.longhands.has(lh)) differences.push(`${where(wk)} | ${lh} | (absent) -> ${[...wl.alts].join(' / ')}`)
  }
  for (const [key, wk] of workIdx) {
    if (baseIdx.has(key)) continue
    const lhs = [...wk.longhands]
    // The verified SVG-fill class rules.
    const bare = wk.sel.replace(/\[data-v\]/g, '')
    if (wk.ctx.length === 0 && wk.sel.includes('[data-v]') && lhs.length && lhs.every(([lh, l]) => l.alts.size === 1 && verifiedKeys.get(`${bare}\u0001${lh}`) === canonDecl(lh, [...l.alts][0]).replace(/ !important$/, ''))) {
      addedByKind.svg.push(`${wk.sel} { ${lhs.map(([lh, l]) => `${lh}: ${[...l.alts][0]}`).join('; ')} }`)
      continue
    }
    // A brand-new component's own rules.
    if (wk.scopes.size && !baseSels.has(wk.sel) && [...wk.scopes].every((h) => newHashes.has(h))) {
      addedByKind.component.push(wk.sel)
      continue
    }
    for (const [lh, wl] of lhs) differences.push(`${where(wk)} | ${lh} | (absent) -> ${[...wl.alts].join(' / ')}`)
    if (!lhs.length) differences.push(`${where(wk)} | - | (absent) -> (empty rule)`)
  }
  if (addedByKind.svg.length) additions.push(`${addedByKind.svg.length} verified SVG-fill class rule(s): ${[...new Set(addedByKind.svg)].join('; ')}`)
  if (addedByKind.component.length) additions.push(`${addedByKind.component.length} selector(s) of new components (${[...new Set(addedByKind.component.map((s) => s.replace(/\[data-v\]/g, '')))].slice(0, 12).join(', ')}${new Set(addedByKind.component).size > 12 ? ', ...' : ''})`)

  // 3. Every unit: the winner after every rule with the selector is applied in order.
  const baseEntryIdx = baseIdx
  const workEntryIdx = workIdx
  for (const [key, bk] of baseEntryIdx) {
    const wk = workEntryIdx.get(key)
    if (!wk) continue
    for (const [lh, l] of bk.longhands) {
      const wl = wk.longhands.get(lh)
      if (!wl) continue
      const f = (x) => `${x.val}${x.imp ? ' !important' : ''}`
      if (f(l.final) !== f(wl.final)) differences.push(`final value | ${where(bk)} | ${lh} | ${f(l.final)} -> ${f(wl.final)}`)
    }
  }

  // 4. Order.
  const byLonghand = new Map()
  for (const [key, bk] of baseEntryIdx) {
    const wk = workEntryIdx.get(key)
    if (!wk) continue
    for (const [lh, l] of bk.longhands) {
      const wl = wk.longhands.get(lh)
      if (!wl) continue
      // Only rules of one unit have an order the build fixes.
      const lk = `${bk.unit}\u0001${lh}`
      if (!byLonghand.has(lk)) byLonghand.set(lk, [])
      byLonghand.get(lk).push({ k: bk, lh, bpos: l.final.pos, wpos: wl.final.pos, val: wl.final, spec: null })
    }
  }
  let harmless = 0
  const swaps = []
  for (const [lk, list] of byLonghand) {
    const lh = lk.split('\u0001')[1]
    list.sort((x, y) => x.bpos - y.bpos)
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i]
        const B = list[j]
        if (A.bpos === B.bpos || A.wpos === B.wpos || A.wpos < B.wpos) continue
        // B now comes before A: the pair swapped.
        if (A.val.val === B.val.val && A.val.imp === B.val.imp) {
          harmless++
          continue
        }
        if (A.val.imp !== B.val.imp) {
          harmless++
          continue
        }
        A.spec ||= specOfSel(A.k.sel)
        B.spec ||= specOfSel(B.k.sel)
        if (cmp(A.spec, B.spec) !== 0) {
          harmless++
          continue
        }
        swaps.push(`order | ${where(A.k)} | ${lh} | ${A.val.val} was before ${where(B.k).replace(' | ', ' ')} ${B.val.val}, now after it`)
      }
    }
  }
  differences.push(...swaps)

  // 5. Shorthand against the longhands it resets, per selector.
  for (const [key, bk] of baseIdx) {
    const wk = workIdx.get(key)
    if (!wk || bk.atomic) continue
    const pairs = (seq) => {
      const out = new Set()
      for (let i = 0; i < seq.length; i++) for (let j = i + 1; j < seq.length; j++) if (seq[i] !== seq[j] && related(seq[i], seq[j])) out.add(`${seq[i]} before ${seq[j]}`)
      return out
    }
    const bp = pairs(bk.seq)
    const wp = pairs(wk.seq)
    for (const p of wp) {
      const [first, second] = p.split(' before ')
      if (!bp.has(p) && bp.has(`${second} before ${first}`)) differences.push(`order within a selector | ${where(bk)} | ${second} was before ${first}, now after it`)
    }
  }
  if (harmless) notes.push(`${harmless} pair(s) of rules swapped places but cannot compete (equal values, different importance, or different specificity)`)
  return { differences, additions, notes }
}

function specOfSel(sel) {
  try {
    return specificity(sel.replace(/\[data-v\]/g, '[data-v-x]'))
  } catch {
    return [9, 9, 9]
  }
}
