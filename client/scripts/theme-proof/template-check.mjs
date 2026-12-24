// Proves that a colour moved out of a template attribute still paints the same.
//
// check.mjs reads <style> blocks, so it cannot judge a change like
//   <g fill="#0394a6">  ->  <g class="rs-fill-accent"> + .rs-fill-accent { fill: var(--rs-accent) }
// This module compares the BASE template of a .vue file with the working one.
// Every hard-coded colour in a fill/stroke/stop-color/flood-color/lighting-color
// attribute or in a style attribute that is gone from an element must have been
// replaced, on the same element, by a class whose rule in the file's <style>
// resolves (classic tokens) to exactly the same colour for the same property.
// Such a rule is "verified" and is not reported as an addition.
//
// Why "no other rule may be beaten by the class": a presentation attribute has
// the lowest priority there is, so in BASE any CSS rule that reached the
// element overrode it. The class rule (a scoped class rule weighs 0,2,0) is
// stronger than most. If another rule for the same property could reach the
// element and the class rule would now win over it, the element would change
// colour; if the other rule is stronger than the class rule, nothing changes.
//
// The limit: the rules considered are the file's own <style> blocks, the global
// stylesheet and the unscoped <style> blocks of every other component, matched
// against the element by tag, class and the ancestors inside this template.
// Ancestors in a parent component's markup, pseudo-classes, attribute values and
// classes bound at run time are unknown, so such a rule counts as "could reach".
// Only the property named in the attribute is looked at (fill, stroke, ...;
// never a shorthand such as `background` for `background-color`). A rule written
// in another file's scoped block can only reach this component's root element.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { relative, join } from 'node:path'
import { cmp, compoundsOf, matchSelector, specificity, splitList } from './selectors.mjs'
import { byText, canonDecl, canonValue, flatten, isLookScoped, resolveTokens, vueStyleAttrs, walkFiles } from './lib.mjs'

const require = createRequire(import.meta.url)
const { parse: parseSfc } = require('@vue/compiler-sfc')

const COLOUR_ATTRS = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color'])

const isColour = (v) => /^rgba?\(/.test(canonValue(v)) || /\b(?:rgba?|hsla?)\(|#[0-9a-f]{3,8}\b/i.test(v)

// ------------------------------------------------------------------- template

function parseStyleAttr(text) {
  const out = new Map()
  for (const part of text.split(';')) {
    const i = part.indexOf(':')
    if (i < 0) continue
    out.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim())
  }
  return out
}

// Every element of a template in document order, with what the proof needs.
export function templateElements(source, filename) {
  const { descriptor, errors } = parseSfc(source, { filename })
  if (errors.length) throw new Error(`${filename}: ${errors[0].message}`)
  const ast = descriptor.template && descriptor.template.ast
  const out = []
  if (!ast) return out
  const walk = (node, parent) => {
    let here = parent
    if (node.type === 1) {
      const attrs = {}
      let classes = []
      let dynClass = false
      let dynClassText = ''
      let dynAttrs = false
      let dynStyle = false
      let style = new Map()
      // What a binding says, by attribute name: two bindings are the same only if their text is.
      const bound = new Map()
      for (const p of node.props) {
        if (p.type === 6) {
          const v = p.value ? p.value.content : ''
          if (p.name === 'class') classes = v.split(/\s+/).filter(Boolean)
          else if (p.name === 'style') style = parseStyleAttr(v)
          else attrs[p.name] = v
        } else if (p.type === 7) {
          const arg = p.arg && p.arg.isStatic ? p.arg.content : null
          if (p.name === 'bind' && arg === 'class') {
            dynClass = true
            dynClassText += ' ' + (p.exp ? p.exp.loc.source : '')
          }
          else if (p.name === 'bind' && arg === 'style') {
            dynStyle = true
            bound.set('style', p.exp ? p.exp.loc.source : '')
          } else if (p.name === 'bind' && arg === null) {
            dynClass = true
            dynAttrs = true
            dynStyle = true
            bound.set('v-bind', p.exp ? p.exp.loc.source : '')
          } else if (p.name === 'bind' && arg === 'id') dynAttrs = true
          else if (p.name === 'bind' && arg && COLOUR_ATTRS.has(arg)) {
            dynAttrs = true
            bound.set(arg, p.exp ? p.exp.loc.source : '')
          }
        }
      }
      here = { tag: node.tag, native: node.tagType === 0, opaque: node.tagType !== 0, classes, dynClass, dynClassText, attrs, style, bound, dynAttrs, dynStyle, parent, index: out.length }
      out.push(here)
    }
    if (node.children) for (const c of node.children) if (typeof c === 'object') walk(c, here)
  }
  walk(ast, null)
  return out
}

// The colour-bearing slots of an element: [{ slot, prop, value }].
function slotsOf(el) {
  const out = []
  for (const name of COLOUR_ATTRS) if (Object.hasOwn(el.attrs, name) && isColour(el.attrs[name])) out.push({ slot: name, prop: name, value: el.attrs[name] })
  for (const [prop, value] of el.style) if (isColour(value)) out.push({ slot: `style:${prop}`, prop, value })
  return out
}

// Everything on an element that can set a colour, in whatever spelling: the
// colour attributes (hex, named, currentColor or bound), colour-bearing style
// declarations, and bindings that may set either. Two elements paint alike only
// if their surfaces are equal, so a colour that is added, changed or bound
// shows up here even where slotsOf (hard-coded hex or rgb only) does not look.
const STYLE_COLOUR = /color|^fill$|^stroke$|^background|^border|^outline|shadow|^filter$/
function colourSurface(el) {
  const out = new Map()
  for (const name of COLOUR_ATTRS) {
    if (Object.hasOwn(el.attrs, name)) out.set(name, isColour(el.attrs[name]) ? canonDecl(name, el.attrs[name]) : el.attrs[name].trim().toLowerCase())
    if (el.bound.has(name)) out.set(`:${name}`, el.bound.get(name))
  }
  for (const [prop, value] of el.style) if (STYLE_COLOUR.test(prop)) out.set(`style:${prop}`, isColour(value) ? canonDecl(prop, value) : value.trim().toLowerCase())
  if (el.bound.has('style')) out.set(':style', el.bound.get('style'))
  if (el.bound.has('v-bind')) out.set('v-bind', el.bound.get('v-bind'))
  return out
}

// What identifies an element apart from its colours, for pairing BASE and working markup.
const signature = (el) => el.tag + ' ' + Object.entries(el.attrs).filter(([k]) => !COLOUR_ATTRS.has(k)).map(([k, v]) => `${k}=${v}`).sort(byText).join(' ')

// Pairs the elements of two templates: same position when the markup has the
// same shape, otherwise the longest common run of identical signatures.
function pairElements(base, work) {
  const a = base.map(signature)
  const b = work.map(signature)
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const pairs = new Map()
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) pairs.set(i++, j++)
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return pairs
}

// ------------------------------------------------------------------ the rules

function ruleEntries(css, tokens) {
  return flatten(css).map((e) => {
    const r = resolveTokens(e.val, tokens)
    return { ...e, val: canonDecl(e.prop, r.value), missing: r.missing }
  })
}

// ------------------------------------------------------- where a component sits

// Which templates use which component, so that a rule needing an ancestor that
// is not in the component's own template (`.nav-wrapper .dropdown-menu svg path`)
// can be decided from the markup around its uses instead of being guessed.
// Components are found by tag name (Nuxt's auto-import names: the file name, or
// the folder names followed by it); a page sits in the layouts' <slot />, a
// layout in app.vue's <NuxtLayout />. A component used some other way
// (<component :is>) is not seen: its chain stays open ('maybe').
const norm = (s) => s.replace(/-/g, '').toLowerCase()

export function buildUsage(appDir) {
  const files = walkFiles(appDir, (p) => p.endsWith('.vue'))
  const elements = new Map()
  for (const f of files) elements.set(f, templateElements(readFileSync(f, 'utf8'), f))
  const nameOf = new Map() // normalised tag -> files
  for (const f of files) {
    const rel = relative(appDir, f).replace(/\.vue$/, '').split('/')
    const names = new Set([norm(rel[rel.length - 1])])
    const dirs = rel.slice(rel[0] === 'components' ? 1 : 0, -1)
    if (rel[0] === 'components') {
      names.add(norm(dirs.join('') + rel[rel.length - 1]))
      for (let k = 1; k < dirs.length; k++) names.add(norm(dirs.slice(k).join('') + rel[rel.length - 1]))
    }
    if (rel[rel.length - 1] === 'index') for (const n of [...names]) names.add(n)
    for (const n of names) nameOf.set(n, [...(nameOf.get(n) || []), f])
  }
  const parents = new Map(files.map((f) => [f, []]))
  const layouts = files.filter((f) => relative(appDir, f).startsWith('layouts/'))
  const appVue = join(appDir, 'app.vue')
  for (const f of files) {
    for (const el of elements.get(f)) {
      if (el.native) continue
      const key = norm(el.tag).replace(/^lazy/, '')
      for (const target of nameOf.get(key) || []) if (target !== f) parents.get(target).push({ file: f, el })
    }
  }
  for (const f of files) {
    const rel = relative(appDir, f)
    if (rel.startsWith('pages/') || rel === 'error.vue') {
      for (const l of layouts) for (const el of elements.get(l)) if (el.tag === 'slot') parents.get(f).push({ file: l, el })
    }
    if (rel.startsWith('layouts/')) for (const el of elements.get(appVue) || []) if (el.tag === 'NuxtLayout') parents.get(f).push({ file: appVue, el })
  }
  return { elements, parents, appVue, cache: new Map() }
}

const BODY = [
  { tag: 'body', classes: [], attrs: {}, style: new Map() },
  { tag: 'html', classes: [], attrs: {}, style: new Map() },
]
const DOCUMENT = [
  { tag: 'div', classes: [], attrs: { id: '__nuxt' }, style: new Map() },
  { tag: 'body', classes: [], attrs: {}, style: new Map() },
  { tag: 'html', classes: [], attrs: {}, style: new Map() },
]

// Tags that put nothing of their own into the page: a <template> wrapper, a
// <slot />, and the framework components that only render what they hold.
const TRANSPARENT = new Set(['template', 'slot', 'bapp', 'nuxtlayout', 'nuxtpage', 'clientonly', 'transition', 'transitiongroup', 'keepalive', 'suspense', 'nuxterrorboundary'])
const isTransparent = (el) => TRANSPARENT.has(el.tag.toLowerCase())

// The element and its ancestors within the template, as the DOM will have them.
// A <Teleport to="body"> ends the chain: what it holds hangs from <body>.
function domChain(el) {
  const out = []
  for (let p = el; p; p = p.parent) {
    if (p.tag.toLowerCase() === 'teleport') return [out, p.attrs.to === 'body' ? 'body' : 'open']
    if (!isTransparent(p)) out.push(p)
  }
  return [out, false]
}

// Every way the element can be nested, nearest ancestor first: [{ nodes, open }].
// `open` means the chain may continue in markup the proof cannot see.
function chains(usage, file, el, depth = 0) {
  const key = `${file}#${el.index}`
  if (depth === 0 && usage.cache.has(key)) return usage.cache.get(key)
  const [inner, teleported] = domChain(el)
  const ups = teleported ? [] : usage.parents.get(file) || []
  let out
  if (teleported) out = [{ nodes: [...inner, ...BODY], open: teleported === 'open' }]
  else if (!ups.length) out = [{ nodes: file === usage.appVue ? [...inner, ...DOCUMENT] : inner, open: file !== usage.appVue }]
  else if (depth >= 7) out = [{ nodes: inner, open: true }]
  else {
    out = []
    for (const u of ups) {
      for (const alt of chains(usage, u.file, u.el, depth + 1)) {
        // The using tag is the component itself, not a DOM ancestor of its root.
        out.push({ nodes: [...inner, ...alt.nodes.slice(1)], open: alt.open })
        if (out.length > 300) break
      }
      if (out.length > 300) {
        out.push({ nodes: inner, open: true })
        break
      }
    }
  }
  if (depth === 0) usage.cache.set(key, out)
  return out
}

function link(nodes) {
  let parent = null
  for (let i = nodes.length - 1; i >= 0; i--) parent = { ...nodes[i], parent }
  return parent
}

const orTri = (a, b) => (a === true || b === true ? true : a === 'maybe' || b === 'maybe' ? 'maybe' : false)

// Does the single selector reach the element, anywhere the component is used?
function reaches(sel, usage, file, el) {
  let r = false
  for (const alt of chains(usage, file, el)) {
    r = orTri(r, matchSelector(sel, link(alt.nodes), { outside: alt.open }))
    if (r === true) break
  }
  return r
}

// Inside this template only: what a rule written in this file can count on.
const reachesInside = (sel, el) => matchSelector(sel, link(domChain(el)[0]), { outside: false })

// ----------------------------------------------------------------- the check

// file: absolute path of the working .vue file; baseFile: its BASE copy.
// styleBlocks: [{ entries, scoped }] of the working file, in order (entries
// resolved with classic tokens); others: a function returning [{ sel, prop, val,
// imp, ctx, rid, where }] from the global stylesheet and every other component's
// unscoped blocks (called only when a replacement needs it); tokens: the classic
// token values; usage: buildUsage(appDir).
// Returns { problems: ['template | <element> | <slot> | <text>'], verified: [{ block, sel, prop, val }] }.
export function checkTemplate({ file, baseFile, styleBlocks, others, tokens, usage }) {
  const baseEls = templateElements(readFileSync(baseFile, 'utf8'), baseFile)
  const workEls = templateElements(readFileSync(file, 'utf8'), file)
  const problems = []
  const verified = []
  const pairs = pairElements(baseEls, workEls)
  const replaced = new Map() // `${block}|${sel}|${prop}` -> Set of work element indexes that needed the rule

  const describe = (el) => `<${el.tag}${el.classes.length ? ' class="' + el.classes.join(' ') + '"' : ''}>`

  baseEls.forEach((bel, bi) => {
    const baseSlots = slotsOf(bel)
    if (!baseSlots.length) return
    const wi = pairs.get(bi)
    if (wi === undefined) {
      for (const s of baseSlots) problems.push(`template | ${describe(bel)} | ${s.slot} | ${canonDecl(s.prop, s.value)} -> (element gone)`)
      return
    }
    const wel = workEls[wi]
    for (const s of baseSlots) {
      const want = canonDecl(s.prop, s.value)
      const isStyle = s.slot.startsWith('style:')
      const now = isStyle ? wel.style.get(s.prop) : wel.attrs[s.slot]
      if (now !== undefined) {
        // A style attribute may carry a token; var() in a presentation attribute is not the same thing.
        const got = canonDecl(s.prop, isStyle ? resolveTokens(now, tokens).value : now)
        if (got !== want) problems.push(`template | ${describe(wel)} | ${s.slot} | ${want} -> ${got}`)
        continue
      }
      const reason = verifyReplacement({ file, wel, s, want, styleBlocks, others, usage, replaced })
      if (reason) problems.push(`template | ${describe(wel)} | ${s.slot} | ${want} -> ${reason}`)
    }
  })

  // Everything else that can colour an element must be the same in both: a
  // colour added to an element, a named or bound one, currentColor. The slots
  // handled above (a hard-coded colour BASE had) are judged there.
  const baseOf = new Map([...pairs].map(([i, j]) => [j, i]))
  workEls.forEach((wel, wi) => {
    const wsurf = colourSurface(wel)
    const bi = baseOf.get(wi)
    const bel = bi === undefined ? null : baseEls[bi]
    const bsurf = bel ? colourSurface(bel) : new Map()
    const handled = new Set(bel ? slotsOf(bel).map((s) => s.slot) : [])
    for (const key of new Set([...bsurf.keys(), ...wsurf.keys()])) {
      if (handled.has(key) || bsurf.get(key) === wsurf.get(key)) continue
      const was = bsurf.has(key) ? bsurf.get(key) : bel ? '(absent)' : '(element is new)'
      const now = wsurf.has(key) ? wsurf.get(key) : '(absent)'
      problems.push(`template | ${describe(wel)} | ${key} | ${was} -> ${now}`)
    }
  })

  // A verified rule must reach no element that did not need it.
  for (const [key, needed] of replaced) {
    const [block, sel, prop] = key.split('|')
    const entry = styleBlocks[Number(block)].entries.find((e) => e.sel === sel && e.prop === prop && e.ctx.length === 0)
    const stray = workEls.filter((el) => {
      if (needed.has(el.index) || el.tag === 'template' || el.tag === 'slot') return false
      return splitList(sel).some((one) => {
        const m = reachesInside(one, el)
        if (m === true) return true
        // A class bound at run time is only a worry when the binding names the class.
        const names = compoundsOf(one).at(-1).parts.filter((n) => n.type === 'class').map((n) => n.value)
        return m === 'maybe' && el.dynClassText && names.some((n) => el.dynClassText.includes(n))
      })
    })
    if (stray.length) problems.push(`template | ${stray.map(describe).join(' ')} | ${prop} | rule ${sel} also reaches an element whose ${prop} was not replaced by it`)
    else verified.push({ block: Number(block), sel, prop, val: entry.val })
  }
  return { problems, verified }
}

// Returns '' when the replacement is proven, else the reason it is not.
function verifyReplacement({ file, wel, s, want, styleBlocks, others, usage, replaced }) {
  if (!wel.native) return '(on a component, not on an element)'
  if (wel.dynAttrs || wel.dynStyle) return '(attribute or style bound at run time; cannot prove)'
  if (wel.style.has(s.prop) || (s.slot !== s.prop && s.prop in wel.attrs)) return '(still set on the element another way)'
  if (!wel.classes.length) return '(attribute removed, no class on the element)'
  let why = '(no class on the element has a rule that gives this colour)'
  for (const [bi, block] of styleBlocks.entries()) {
    // Without `scoped` the rule would reach every element with the class in the app.
    if (!block.scoped) continue
    for (const e of block.entries) {
      if (e.ctx.length || e.prop !== s.prop || e.imp || isLookScoped(e.sel)) continue
      const hits = splitList(e.sel).filter((one) => reachesInside(one, wel) === true)
      if (!hits.length) continue
      if (e.val !== want) {
        why = `(rule ${e.sel} gives ${e.val})`
        continue
      }
      if (e.missing && e.missing.length) {
        why = `(rule ${e.sel} uses an undefined token)`
        continue
      }
      // A scoped rule's selector gains [data-v] on its last compound: one more class of weight.
      const mine = hits.map(specificity).reduce((m, x) => (cmp(x, m) > 0 ? x : m), [0, 0, 0])
      mine[1] += 1
      // Anything else that could reach the element and that this rule would now beat.
      const beaten = []
      const consider = (o, scoped, label) => {
        if (o.prop !== s.prop || (o.ctx.length === 0 && o.rid === e.rid && o.sel === e.sel) || isLookScoped(o.sel)) return
        for (const one of splitList(o.sel)) {
          const sp = specificity(one)
          if (scoped) sp[1] += 1
          // Stronger rules win now as they did before; an equal weight is decided by order across files.
          if (o.imp || cmp(sp, mine) > 0) continue
          if (reaches(one, usage, file, wel) !== false) beaten.push(`${label}: ${one}`)
        }
      }
      styleBlocks.forEach((b2, bj) => b2.entries.forEach((o) => consider(o, b2.scoped, `<style> block ${bj + 1}`)))
      for (const o of others()) consider(o, false, o.where)
      if (beaten.length) {
        why = `(rule ${e.sel} would now beat ${beaten[0]})`
        continue
      }
      const key = `${bi}|${e.sel}|${e.prop}`
      if (!replaced.has(key)) replaced.set(key, new Set())
      replaced.get(key).add(wel.index)
      return ''
    }
  }
  return why
}

// Entries of every <style> block of a working file, resolved with classic tokens.
export function styleBlocksOf(file, compiledBlocks, tokens) {
  const attrs = vueStyleAttrs(file)
  return compiledBlocks.map((css, i) => ({ entries: ruleEntries(css, tokens), scoped: attrs[i].scoped }))
}
