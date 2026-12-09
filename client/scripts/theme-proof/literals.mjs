// Finds colour literals (and uses of colour Sass variables) in the stylesheet
// sources: the partials and every <style> block of every .vue file. The sources
// are SCSS, which postcss cannot parse, so this scans declarations directly.
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createRequire } from 'node:module'
import { CLIENT, walkFiles } from './lib.mjs'

const require = createRequire(import.meta.url)
const { parse: parseSfc } = require('@vue/compiler-sfc')

// Colour keywords that count as literals. `transparent`, `inherit` and
// `currentColor` do not: they carry no colour of their own.
const KEYWORDS = new Set(['black', 'white', 'grey', 'gray', 'lightgrey', 'lightgray'])

// Sass variables that hold colours (see _variables.scss). Using one is as much a
// hard-wired colour as a literal, so each use is counted too.
export const COLOUR_VARS = [
  '$blue', '$focus1', '$brand', '$black', '$brand-muted', '$white', '$brand-light', '$brand-danger',
  '$brand-placeholder', '$brand-grey', '$brand-grey-darker', '$brand-black', '$brand-orange', '$brand-blue',
  '$brand-orange-official', '$brand-red', '$map-cluster-small', '$map-cluster-medium', '$map-cluster-large',
  '$map-pin-yours', '$map-pin-hover', '$primary', '$warning', '$info', '$success', '$danger', '$body-bg',
]

// A Sass colour variable stands for the value it holds.
export const SASS = {
  $black: '#222', '$brand-black': '#222', $white: '#fff', $brand: '#0394a6', $primary: '#0394a6',
  '$brand-light': '#4aaebc', '$brand-orange': '#ffbe5f', $warning: '#ffbe5f', '$brand-grey': '#f5f7fa', '$body-bg': '#f5f7fa',
  '$brand-muted': '#6c757d', '$brand-placeholder': '#6c757d', '$brand-danger': '#dc3545', $danger: '#dc3545',
  '$brand-grey-darker': '#dce3ec', $blue: '#007bff', $focus1: '#0062cc', '$brand-red': '#f45b69', '$brand-blue': '#0faca8',
  '$brand-orange-official': '#f18f01', '$map-cluster-small': '#fff396', '$map-cluster-medium': '#ffd16a',
  '$map-cluster-large': '#f18f01', '$map-pin-yours': '#21a453', '$map-pin-hover': '#f45b69', $info: '#d0dae6', $success: '#3fce97',
}
export const KEYWORD = { black: '#000', white: '#fff', grey: 'gray', gray: 'gray', lightgrey: 'lightgrey', lightgray: 'lightgrey' }
export const valueKey = (lit) => SASS[lit] || KEYWORD[lit] || lit

// Blank out comments and string contents (keeping offsets and newlines) so that
// "// not a colour" and url(http://x) never look like declarations.
export function blank(src) {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end < 0 ? src.length : end + 2
      out += src.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (c === '/' && n === '/' && src[i - 1] !== ':') {
      const end = src.indexOf('\n', i)
      const stop = end < 0 ? src.length : end
      out += ' '.repeat(stop - i)
      i = stop
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      out += c + src.slice(i + 1, j).replace(/[^\n]/g, ' ') + (src[j] === c ? c : '')
      i = j + 1
    } else {
      out += c
      i++
    }
  }
  return out
}

// Replace var(--rs-x ...) calls by spaces: whatever sits in their fallback is not a literal.
function maskTokens(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const j = text.indexOf('var(--rs-', i)
    if (j < 0) {
      out += text.slice(i)
      break
    }
    out += text.slice(i, j)
    let d = 0
    let k = j + 3
    for (; k < text.length; k++) {
      if (text[k] === '(') d++
      else if (text[k] === ')' && --d === 0) break
    }
    out += text.slice(j, k + 1).replace(/[^\n]/g, ' ')
    i = k + 1
  }
  return out
}

const HEX = /(?<![\w#&-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])/g
const FUNC = /(?<![\w-])(rgba?|hsla?)\(/gi

// The literals in one declaration value: [{ literal, index }].
export function literalsInValue(value) {
  const text = maskTokens(value)
  const found = []
  let rest = text
  // Colour functions first (balanced), so their digits are not read as anything else.
  let m
  FUNC.lastIndex = 0
  const taken = []
  while ((m = FUNC.exec(text))) {
    let d = 0
    let k = m.index + m[0].length - 1
    for (; k < text.length; k++) {
      if (text[k] === '(') d++
      else if (text[k] === ')' && --d === 0) break
    }
    // Judge the call on the unmasked text, so rgba(var(--rs-x-rgb), .5) is not a literal.
    const lit = value.slice(m.index, k + 1).replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ')
    // Arguments that are Sass variables are counted as variables, not as a literal colour.
    if (!/[$]/.test(lit) && !/var\(/.test(lit)) {
      found.push({ literal: lit.replace(/(?<![\d.])\.(\d)/g, '0.$1').toLowerCase(), index: m.index })
      taken.push([m.index, k + 1])
    }
    FUNC.lastIndex = k + 1
  }
  for (const [s, e] of taken) rest = rest.slice(0, s) + ' '.repeat(e - s) + rest.slice(e)
  HEX.lastIndex = 0
  while ((m = HEX.exec(rest))) found.push({ literal: m[0].toLowerCase(), index: m.index })
  for (const mm of rest.matchAll(/(?<![\w$#.@%-])([A-Za-z]+)(?![\w(-])/g)) {
    const w = mm[1].toLowerCase()
    if (KEYWORDS.has(w)) found.push({ literal: w, index: mm.index })
  }
  for (const mm of rest.matchAll(/\$[\w-]+/g)) {
    if (COLOUR_VARS.includes(mm[0])) found.push({ literal: mm[0], index: mm.index })
  }
  return found.sort((a, b) => a.index - b.index)
}

// Declarations and @include/@if-style lines in blanked source: [{ prop, value, line }].
export function declarations(source, firstLine = 1) {
  const text = blank(source)
  const out = []
  const re = /([$@]?[\w-]+)\s*:\s*([^;{}]*?)\s*(?=;|}|$)/g
  let m
  while ((m = re.exec(text))) {
    // Skip pseudo-selectors that slipped through (a "{" before the next ";" ends a value).
    const upto = text.slice(m.index, re.lastIndex + 1)
    if (/\{/.test(upto.slice(m[1].length))) continue
    const line = firstLine + text.slice(0, m.index).split('\n').length - 1
    out.push({ prop: m[1], value: m[2], line })
  }
  // Sass function-style uses outside declarations: @include x(#fff), @if $a == #fff.
  for (const mm of text.matchAll(/@(?:include|if|else if|return)\b[^;{}\n]*/g)) {
    const line = firstLine + text.slice(0, mm.index).split('\n').length - 1
    out.push({ prop: '@' + mm[0].split(/\s/)[0].slice(1), value: mm[0], line })
  }
  return out
}

// Every literal of one file: [{ literal, line }].
export function fileLiterals(file) {
  const src = readFileSync(file, 'utf8')
  const out = []
  const scan = (text, first) => {
    for (const d of declarations(text, first)) {
      for (const f of literalsInValue(d.value)) out.push({ literal: f.literal, line: d.line, prop: d.prop, value: d.value })
    }
  }
  if (file.endsWith('.vue')) {
    const { descriptor } = parseSfc(src, { filename: file })
    for (const s of descriptor.styles) scan(s.content, s.loc.start.line)
  } else scan(src, 1)
  return out
}

// Attributes of a template that carry a colour: inline styles (static and
// bound) and the SVG paint attributes. A theme cannot reach a colour written
// there any more than one in a stylesheet.
const COLOUR_ATTRS = /(?<![\w:-])(:?)(style|fill|stroke|stop-color|flood-color|lighting-color|color|bgcolor)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

// Every colour literal in the template of a .vue file: [{ literal, line }].
export function templateLiterals(file) {
  if (!file.endsWith('.vue')) return []
  const src = readFileSync(file, 'utf8')
  const { descriptor } = parseSfc(src, { filename: file })
  const tpl = descriptor.template
  if (!tpl) return []
  const out = []
  for (const m of tpl.content.matchAll(COLOUR_ATTRS)) {
    const value = m[3] ?? m[4]
    const line = tpl.loc.start.line + tpl.content.slice(0, m.index).split('\n').length - 1
    for (const f of literalsInValue(value)) out.push({ literal: f.literal, line })
  }
  return out
}

// { 'app/relative/path': { literal: count } } for the whole app. Colours in a
// component's template are counted under 'app/path.vue#template'. The token file
// itself is where classic values live, so it is not scanned; nor is the modern
// look's file, whose job is to hold that look's values.
export function collectLiterals(appDir = join(CLIENT, 'app')) {
  const files = walkFiles(appDir, (p) => (p.endsWith('.vue') || (p.endsWith('.scss') && p.includes('/assets/css/'))) && !p.endsWith('_tokens.scss') && !p.endsWith('_theme-modern.scss'))
  const result = {}
  const sites = {}
  for (const f of files) {
    const rel = 'app/' + relative(appDir, f)
    for (const [key, lits] of [[rel, fileLiterals(f)], [rel + '#template', templateLiterals(f)]]) {
      if (!lits.length) continue
      result[key] = {}
      sites[key] = lits
      for (const l of lits) result[key][l.literal] = (result[key][l.literal] || 0) + 1
    }
  }
  return { counts: result, sites }
}
