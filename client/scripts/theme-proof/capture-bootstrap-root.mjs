#!/usr/bin/env node
// Stores Bootstrap's compiled :root custom properties from the BASE build as
// tests/theme/bootstrap-root-base.json. The mapping block in _bootstrap.scss is
// checked against this copy. Only needed if BASE itself ever changes.
//
//   node scripts/theme-proof/capture-bootstrap-root.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import { CLIENT, PROOF_DIR } from './lib.mjs'

const dir = join(PROOF_DIR, 'base-build', '_nuxt')
const entry = readdirSync(dir).find((f) => /^entry\..*\.css$/.test(f))
const root = {}
postcss.parse(readFileSync(join(dir, entry), 'utf8')).walkRules((rule) => {
  if (rule.selector.replace(/\s+/g, '') !== ':root,[data-bs-theme=light]') return
  rule.each((d) => {
    if (d.type === 'decl' && d.prop.startsWith('--bs-')) root[d.prop] = d.value
  })
})
writeFileSync(join(CLIENT, 'tests/theme/bootstrap-root-base.json'), JSON.stringify(root, null, 2) + '\n')
console.log(`${Object.keys(root).length} properties from ${entry}`)
