// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BASE_COMMIT, CLIENT, baseCommitReachable, baseValueText, loadTokens, tokenFileProblems, tokensNotInBase, walkFiles } from '../../scripts/theme-proof/lib.mjs'

const APP = join(CLIENT, 'app')
const tokens = loadTokens(APP)

// A mistyped var(--rs-x) is invalid at computed-value time: the declaration
// silently drops (a shadow vanishes, a colour falls back). Nothing else would
// notice, so every use must name a token _tokens.scss defines.
describe('design tokens', () => {
  it('defines tokens', () => {
    expect(Object.keys(tokens).length).toBeGreaterThan(50)
  })

  it('defines every --rs-* property the app uses', () => {
    const files = walkFiles(APP, (p) => /\.(scss|vue)$/.test(p))
    const missing = []
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/var\(\s*(--rs-[\w-]+)/g)) {
        if (!Object.hasOwn(tokens, m[1])) missing.push(`${f.replace(CLIENT + '/', '')}: ${m[1]}`)
      }
    }
    expect(missing).toEqual([])
  })

  // A token set again in a rule changes every var() inside that rule, which no
  // comparison of resolved values can see. They are declared once, in _tokens.scss;
  // a theme sets them from a theme file, never from a component.
  it('declares --rs-* properties nowhere but the token file', () => {
    const files = walkFiles(APP, (p) => /\.(scss|css|vue|js|ts)$/.test(p) && !p.endsWith('_tokens.scss') && !p.endsWith('_theme-modern.scss'))
    const declaring = /(?<![\w-])--rs-[\w-]+['"]?\s*:|@property\s+--rs-|setProperty\(\s*['"`]--rs-|setProperty\(\s*[^'"`)]*--rs-/
    const found = []
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
        .replace(/^\s*\/\/.*$/gm, '')
      text.split('\n').forEach((line, i) => {
        // The first-paint script lists the shape each saved value must have before it
        // goes onto <html>: those keys are patterns to check against, not declarations.
        if (f.endsWith('app/utils/themeBootScript.js') && /^'--rs-[\w-]+':\s*\/\^/.test(line.trim())) return
        if (declaring.test(line)) found.push(`${f.replace(CLIENT + '/', '')}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(found).toEqual([])
  })

  it('declares each --rs-* property once, in one :root block of the token file', () => {
    expect(tokenFileProblems(APP)).toEqual([])
  })

  it('only refers to tokens that exist from inside the token file', () => {
    const text = readFileSync(join(APP, 'assets/css/_tokens.scss'), 'utf8')
    for (const m of text.matchAll(/var\(\s*(--rs-[\w-]+)/g)) expect(tokens).toHaveProperty([m[1]])
  })

  it('names only defined tokens in the literal-to-token map', () => {
    const map = JSON.parse(readFileSync(join(CLIENT, 'scripts/theme-proof/token-map.json'), 'utf8'))
    const named = new Set()
    const scan = (text) => {
      for (const m of String(text).matchAll(/--rs-[\w-]+/g)) named.add(m[0])
    }
    Object.values(map.values).flat().forEach((e) => scan(e.token))
    map.noncolour.forEach((e) => scan(e.token))
    map.composites.forEach((e) => scan(e.token))
    expect([...named].filter((n) => !Object.hasOwn(tokens, n))).toEqual([])
  })

  // Classic must look exactly as it did, so a token's value has to be something
  // BASE really compiles. (Needs the BASE commit in the git history.)
  it.skipIf(!baseCommitReachable())(`holds only values that ${BASE_COMMIT} compiles`, () => {
    expect(tokensNotInBase(tokens, baseValueText())).toEqual([])
  }, 120000)
})
