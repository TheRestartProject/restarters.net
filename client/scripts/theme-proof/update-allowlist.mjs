#!/usr/bin/env node
// Rewrites tests/theme/literal-allowlist.json from the current stylesheets:
// { file: { literal: count } } for every colour literal (and colour Sass
// variable) still written out. Run it after converting a file, so the list only
// ever shrinks; the guard fails if the list is longer than the tree.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLIENT, byText } from './lib.mjs'
import { collectLiterals } from './literals.mjs'

export const ALLOWLIST = join(CLIENT, 'tests/theme/literal-allowlist.json')

const { counts } = collectLiterals()
const sorted = Object.fromEntries(
  Object.keys(counts)
    .sort(byText)
    .map((f) => [f, Object.fromEntries(Object.entries(counts[f]).sort(([a], [b]) => a.localeCompare(b)))]),
)
writeFileSync(ALLOWLIST, JSON.stringify(sorted, null, 2) + '\n')
const total = Object.values(sorted).reduce((a, f) => a + Object.values(f).reduce((x, y) => x + y, 0), 0)
console.log(`allowlist: ${total} literals in ${Object.keys(sorted).length} files`)
