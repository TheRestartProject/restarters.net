// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLIENT } from '../../scripts/theme-proof/lib.mjs'
import { collectLiterals, valueKey } from '../../scripts/theme-proof/literals.mjs'

const allowlist = JSON.parse(readFileSync(join(CLIENT, 'tests/theme/literal-allowlist.json'), 'utf8'))
const map = JSON.parse(readFileSync(join(CLIENT, 'scripts/theme-proof/token-map.json'), 'utf8'))
const { counts } = collectLiterals()

function suggest(literal) {
  const tokens = (map.values[valueKey(literal)] || []).map((e) => e.token)
  return tokens.length ? `use one of ${[...new Set(tokens)].join(', ')}` : 'pick a token from _tokens.scss or add one'
}

// Colours must come from tokens so a theme can reach them. What is still
// written out is listed in literal-allowlist.json; the list may shrink, never
// grow. After converting a file run `npm run theme:allowlist`.
describe('colour literals', () => {
  it('adds none that the allowlist does not already hold', () => {
    const extra = []
    for (const [file, lits] of Object.entries(counts)) {
      for (const [lit, n] of Object.entries(lits)) {
        const allowed = allowlist[file]?.[lit] ?? 0
        if (n > allowed) extra.push(`${file}: ${n - allowed} new ${lit} (${suggest(lit)}; see scripts/theme-proof/TOKEN-MAP.md)`)
      }
    }
    expect(extra).toEqual([])
  })

  it('leaves no stale entries in the allowlist', () => {
    const stale = []
    for (const [file, lits] of Object.entries(allowlist)) {
      for (const [lit, allowed] of Object.entries(lits)) {
        const n = counts[file]?.[lit] ?? 0
        if (n < allowed) stale.push(`${file}: ${lit} allowed ${allowed}, found ${n}`)
      }
    }
    expect(stale, 'run `npm run theme:allowlist` so the list shrinks with the tree').toEqual([])
  })
})
