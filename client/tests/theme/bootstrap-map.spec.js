// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLIENT, canonDecl, compileScssFile, computedRoot, flatten, loadTokens, resolveTokens } from '../../scripts/theme-proof/lib.mjs'

const APP = join(CLIENT, 'app')
// Bootstrap's compiled :root custom properties in the BASE build (captured by
// scripts/theme-proof/capture-bootstrap-root.mjs).
const base = JSON.parse(readFileSync(join(CLIENT, 'tests/theme/bootstrap-root-base.json'), 'utf8'))

// What a theme can reach in Bootstrap's own components goes through these.
const REQUIRED = [
  '--bs-primary', '--bs-primary-rgb', '--bs-link-color', '--bs-link-color-rgb', '--bs-link-hover-color', '--bs-link-hover-color-rgb',
  '--bs-body-bg', '--bs-body-bg-rgb', '--bs-body-color', '--bs-body-color-rgb', '--bs-emphasis-color', '--bs-emphasis-color-rgb',
  '--bs-border-color', '--bs-warning', '--bs-warning-rgb', '--bs-focus-ring-color', '--bs-body-font-family',
]

describe('Bootstrap property mapping', () => {
  const entries = flatten(compileScssFile(join(APP, 'assets/css/restarters.scss')))
  const tokens = loadTokens(APP)
  const mapped = entries.filter((e) => e.ctx.length === 0 && e.sel === ':root' && e.prop.startsWith('--bs-') && e.val.includes('--rs-'))
  const baseRoot = computedRoot(Object.entries(base).map(([prop, val]) => ({ ctx: [], sel: ':root, [data-bs-theme=light]', prop, val: canonDecl(prop, val) })))

  it('maps every property a theme needs', () => {
    expect(mapped.map((e) => e.prop)).toEqual(expect.arrayContaining(REQUIRED))
  })

  it.each(REQUIRED)('%s keeps the classic value', (prop) => {
    const e = mapped.find((m) => m.prop === prop)
    const classic = canonDecl(prop, resolveTokens(e.val, tokens).value)
    expect(baseRoot.has(prop)).toBe(true)
    expect(baseRoot.resolve(classic)).toBe(baseRoot.resolve(baseRoot.get(prop)))
  })

  it('maps nothing that Bootstrap did not compile', () => {
    expect(mapped.filter((e) => !baseRoot.has(e.prop)).map((e) => e.prop)).toEqual([])
  })

  it('keeps body text apart from ink (#212529, not #222)', () => {
    expect(base['--bs-body-color']).toBe('#212529')
    expect(base['--bs-emphasis-color']).toBe('#222')
  })
})
