// Selector helpers shared by the template check and the build comparison:
// splitting a selector list, specificity, and matching a selector against an
// element of a component template.
//
// Matching is three-valued: true, false or 'maybe'. 'maybe' stands for
// everything a template cannot decide (:hover, attribute values, a class bound
// at run time, ancestors that live in another component). Callers treat
// 'maybe' as "could match", never as "does not".
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const selectorParser = require('postcss-selector-parser')

// Split a selector list at its top-level commas.
export function splitList(sel) {
  const parts = []
  let depth = 0
  let quote = ''
  let from = 0
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) {
      parts.push(sel.slice(from, i).trim())
      from = i + 1
    }
  }
  parts.push(sel.slice(from).trim())
  return parts.filter(Boolean)
}

const PSEUDO_ELEMENTS = new Set([':before', ':after', ':first-line', ':first-letter'])
const isPseudoElement = (p) => p.value.startsWith('::') || PSEUDO_ELEMENTS.has(p.value.toLowerCase())

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const max = (list) => list.reduce((m, s) => (cmp(s, m) > 0 ? s : m), [0, 0, 0])
export const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

function specOf(node) {
  let s = [0, 0, 0]
  node.each((n) => {
    switch (n.type) {
      case 'id':
        s = add(s, [1, 0, 0])
        break
      case 'class':
      case 'attribute':
        s = add(s, [0, 1, 0])
        break
      case 'tag':
        s = add(s, [0, 0, 1])
        break
      case 'pseudo': {
        const v = n.value.toLowerCase()
        if (isPseudoElement(n)) s = add(s, [0, 0, 1])
        else if (v === ':where') break
        else if (v === ':is' || v === ':not' || v === ':has' || v === ':matches') s = add(s, max(n.nodes.map(specOf)))
        else s = add(s, [0, 1, 0])
        break
      }
    }
  })
  return s
}

// Specificity of a single selector as [ids, classes/attributes/pseudo-classes, types].
export function specificity(sel) {
  let out = [0, 0, 0]
  selectorParser((root) => {
    out = max(root.nodes.map(specOf))
  }).processSync(sel)
  return out
}

// The compounds of a single selector, left to right, each with the combinator
// that precedes it: [{ comb: '' | ' ' | '>' | '+' | '~', parts: [node...] }].
export function compoundsOf(sel) {
  let out = []
  selectorParser((root) => {
    const first = root.nodes[0]
    let comb = ''
    let parts = []
    const flush = () => {
      out.push({ comb, parts })
      parts = []
    }
    for (const n of first.nodes) {
      if (n.type === 'combinator') {
        flush()
        comb = n.value.trim() || ' '
      } else if (n.type !== 'comment') parts.push(n)
    }
    flush()
  }).processSync(sel)
  return out
}

const and = (a, b) => (a === false || b === false ? false : a === true && b === true ? true : 'maybe')
const or = (a, b) => (a === true || b === true ? true : a === 'maybe' || b === 'maybe' ? 'maybe' : false)

// An element is { tag, classes: [..], dynClass, attrs: { name: value }, dynAttrs, parent }.
function matchParts(parts, el) {
  // A component tag stands for markup this template does not show.
  if (el.opaque) return parts.every((n) => n.type === 'universal') ? true : 'maybe'
  let r = true
  for (const n of parts) {
    switch (n.type) {
      case 'tag':
        r = and(r, el.tag.toLowerCase() === n.value.toLowerCase())
        break
      case 'universal':
        break
      case 'class':
        r = and(r, el.classes.includes(n.value) ? true : el.dynClass ? 'maybe' : false)
        break
      case 'id':
        r = and(r, el.attrs.id === n.value ? true : el.dynAttrs ? 'maybe' : false)
        break
      case 'attribute':
        // Vue's scope attribute is on every element of the component by construction.
        r = and(r, /^data-v-?/.test(n.attribute) ? true : 'maybe')
        break
      case 'pseudo': {
        const v = n.value.toLowerCase()
        if (isPseudoElement(n)) return false
        if (v === ':not') {
          let any = false
          for (const sub of n.nodes) any = or(any, matchCompoundList(compoundsOfNode(sub), el))
          r = and(r, any === true ? false : any === false ? true : 'maybe')
        } else if (v === ':is' || v === ':where' || v === ':matches') {
          let any = false
          for (const sub of n.nodes) any = or(any, matchCompoundList(compoundsOfNode(sub), el))
          r = and(r, any)
        } else r = and(r, 'maybe')
        break
      }
      default:
        r = and(r, 'maybe')
    }
    if (r === false) return false
  }
  return r
}

function compoundsOfNode(sel) {
  const out = []
  let comb = ''
  let parts = []
  for (const n of sel.nodes) {
    if (n.type === 'combinator') {
      out.push({ comb, parts })
      parts = []
      comb = n.value.trim() || ' '
    } else if (n.type !== 'comment') parts.push(n)
  }
  out.push({ comb, parts })
  return out
}

function matchCompoundList(compounds, el, outside = true) {
  const at = (idx, node) => {
    const own = matchParts(compounds[idx].parts, node)
    if (own === false || idx === 0) return own
    const comb = compounds[idx].comb
    let rest
    if (comb === '>') rest = node.parent ? at(idx - 1, node.parent) : outside ? 'maybe' : false
    else if (comb === ' ') {
      rest = outside ? 'maybe' : false
      for (let p = node.parent; p; p = p.parent) rest = or(rest, at(idx - 1, p))
    } else rest = 'maybe'
    return and(own, rest)
  }
  return at(compounds.length - 1, el)
}

// Does the single selector match the element? `outside` says whether ancestors
// beyond the template (the parent component's markup) may exist.
export function matchSelector(sel, el, { outside = true } = {}) {
  return matchCompoundList(compoundsOf(sel), el, outside)
}
