#!/usr/bin/env node
// Proves the proof: applies deliberate mutations to a temporary copy of the
// stylesheets and checks that check.mjs reports every real change and stays
// silent about every change that only swaps a literal for its token.
//
//   node scripts/theme-proof/selftest.mjs
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLIENT } from './lib.mjs'
import { check } from './check.mjs'

const GLOBAL = 'assets/css/restarters.scss'
const VUE_FILES = ['components/events/EventForm.vue', 'components/groups/GroupStats.vue', 'components/CookieConsent.vue', 'components/CollapsibleSection.vue']

const tmp = mkdtempSync(join(tmpdir(), 'theme-selftest-'))
const app = join(tmp, 'app')
mkdirSync(join(app, 'assets'), { recursive: true })
cpSync(join(CLIENT, 'app/assets/css'), join(app, 'assets/css'), { recursive: true })
for (const f of VUE_FILES) {
  mkdirSync(join(app, f, '..'), { recursive: true })
  cpSync(join(CLIENT, 'app', f), join(app, f))
}
// The accent class that replaces an SVG fill attribute has no BASE counterpart; the fixture copy leaves it out.
{
  const f = join(app, 'components/events/EventForm.vue')
  writeFileSync(f, readFileSync(f, 'utf8').replace(/\n\/\/ The admin card's icon[^\n]*\n\.rs-fill-accent \{[^}]*\}\n/, '\n'))
}

const replace = (from, to) => (text) => {
  if (!text.includes(from)) throw new Error(`self-test drift: "${from}" not found`)
  return text.replace(from, to)
}

// Each case: the file it edits, the edit(s), whether it must be reported, and
// a pattern the report must match when it is.
const cases = [
  // Must be reported
  { name: 'colour changed by one unit (#222 -> #212121)', file: 'assets/css/_edit.scss', edits: [replace('border: 1px solid var(--rs-edge);', 'border: 1px solid #212121;')], report: /_edit|restarters.*\.edit-panel \| border \| 1px solid #222222 -> 1px solid #212121/ },
  {
    name: 'token with the wrong classic value',
    file: 'assets/css/_edit.scss',
    edits: [(t) => t],
    extra: { file: 'assets/css/_tokens.scss', edit: replace('--rs-edge: #222;', '--rs-edge: #212121;') },
    report: /\.edit-panel \| border \| 1px solid #222222 -> 1px solid #212121/,
  },
  { name: 'declaration removed', file: 'assets/css/_cards.scss', edits: [replace('  border-radius: var(--rs-radius);\n', '')], report: /border-radius \| 0 -> \(absent\)|border-radius \|/ },
  {
    name: 'declarations reordered',
    file: 'assets/css/_edit.scss',
    edits: [replace('  border: 1px solid var(--rs-edge);\n  padding: 20px 20px 20px;\n', '  padding: 20px 20px 20px;\n  border: 1px solid var(--rs-edge);\n')],
    report: /\.edit-panel \| (border|padding)/,
  },
  { name: '!important dropped', file: 'assets/css/_buttons.scss', edits: [replace('background-color: var(--rs-paper) !important;', 'background-color: var(--rs-paper);')], report: /background-color \| #ffffff !important -> #ffffff/ },
  { name: 'rgba alpha changed', file: 'assets/css/_entry.scss', edits: [replace('rgba(var(--rs-ink-rgb), 0.125)', 'rgba(34, 34, 34, 0.13)')], report: /rgba\(34, 34, 34, 0\.125\).* -> .*rgba\(34, 34, 34, 0\.13\)/ },
  {
    name: 'shorthand split into longhands (same result, still reported)',
    file: 'assets/css/_edit.scss',
    edits: [replace('  border: 1px solid var(--rs-edge);\n', '  border-width: 1px;\n  border-style: solid;\n  border-color: #222;\n')],
    report: /\.edit-panel \| border/,
  },
  { name: 'mistyped token var(--rs-typo)', file: 'assets/css/_edit.scss', edits: [replace('border: 1px solid var(--rs-edge);', 'border: 1px solid var(--rs-typo);')], report: /undefined token --rs-typo/ },
  { name: 'change inside a media query', file: 'assets/css/_navigation-bar.scss', edits: [replace('border-bottom: 4px solid var(--rs-edge);', 'border-bottom: 5px solid var(--rs-edge);')], report: /@media[^|]*\|[^|]*\| border-bottom \| 4px solid #222222 -> 5px solid #222222/ },
  { name: 'change inside a plain @media block of a .vue file', file: 'components/groups/GroupStats.vue', edits: [replace('border-top: 1px solid var(--rs-edge);', 'border-top: 1px solid #212121;')], report: /@media \(min-width: 768px\)/ },
  { name: 'change inside :deep() in a scoped block', file: 'components/events/EventForm.vue', edits: [replace(':deep(.multiselect) {\n    border: 1px solid var(--rs-edge) !important;', ':deep(.multiselect) {\n    border: 1px solid #212121 !important;')], report: /:deep\(\.multiselect\)/ },
  { name: '--bs-* re-declared with a different value', file: 'assets/css/_bootstrap.scss', edits: [replace('--bs-body-color: var(--rs-text);', '--bs-body-color: var(--rs-ink);')], report: /--bs-body-color \| #212529 -> #222222/ },
  { name: '--bs-* property that Bootstrap never declared', file: 'assets/css/_bootstrap.scss', edits: [replace('--bs-primary: var(--rs-accent);', '--bs-primary: var(--rs-accent);\n  --bs-nonsense: #fff;')], report: /--bs-nonsense/ },

  // Token redefinitions: a custom property set again anywhere changes every var() below it.
  { name: '--rs-* redefined in a rule of a partial', file: 'assets/css/_cards.scss', edits: [replace('.card {', '.card {\n  --rs-ink: red;')], report: /redefines --rs-ink/ },
  { name: '--rs-* redefined in a second :root block', file: 'assets/css/_cards.scss', edits: [(t) => ':root { --rs-ink: red; }\n' + t], report: /redefines --rs-ink/ },
  { name: '--rs-* redefined to its own value in a rule', file: 'assets/css/_cards.scss', edits: [replace('.card {', '.card {\n  --rs-ink: #222;')], report: /redefines --rs-ink/ },
  { name: '--rs-* redefined in a .vue block', file: 'components/CookieConsent.vue', edits: [replace('<style scoped lang="scss">', '<style scoped lang="scss">\n.cookie-consent { --rs-ink: red; }')], report: /redefines --rs-ink/ },

  // Scoping decides which elements a rule reaches.
  { name: '`scoped` removed from a css block', file: 'components/CollapsibleSection.vue', edits: [replace('<style scoped>', '<style>')], report: /<style> attributes \| scoped -> \(none\)/ },
  { name: '`scoped` removed from a scss block', file: 'components/CookieConsent.vue', edits: [replace('<style scoped lang="scss">', '<style lang="scss">')], report: /<style> attributes/ },
  { name: '`scoped` swapped for `module`', file: 'components/CookieConsent.vue', edits: [replace('<style scoped lang="scss">', '<style module lang="scss">')], report: /<style> attributes/ },
  { name: '`src` added to a style block', file: 'components/CollapsibleSection.vue', edits: [replace('<style scoped>', '<style scoped src="./x.css">')], report: /<style> attributes/ },

  // Reports for moved rules say so.
  {
    name: 'declarations reordered are reported as moved',
    file: 'assets/css/_edit.scss',
    edits: [replace('  border: 1px solid var(--rs-edge);\n  padding: 20px 20px 20px;\n', '  padding: 20px 20px 20px;\n  border: 1px solid var(--rs-edge);\n')],
    report: /\.edit-panel \| (border|padding) \| moved\/reordered/,
  },

  // Rules scoped under the look attributes are exempt; the attribute anywhere else is not.
  { name: 'rule outside any look scope', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n.edit-panel-extra { color: red; }\n'], report: /edit-panel-extra/ },
  { name: 'attribute inside a descendant position is not exempt', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n.x html[data-rs-custom] .y { color: red; }\n'], report: /\.x html\[data-rs-custom\] \.y/ },
  { name: 'attribute inside :is() is not exempt', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n.a:is(.b, html[data-rs-custom] .c) { color: red; }\n'], report: /:is\(/ },
  { name: 'one selector of a list outside the scope is not exempt', file: 'assets/css/_edit.scss', edits: [(t) => t + '\nhtml[data-rs-custom] .a, .b { color: red; }\n'], report: /\.b/ },
  { name: 'attribute with a longer name is not exempt', file: 'assets/css/_edit.scss', edits: [(t) => t + '\nhtml[data-rs-customer] .a { color: red; }\n'], report: /data-rs-customer/ },
  { name: 'declaration changed inside an existing rule next to a scoped one', file: 'assets/css/_edit.scss', edits: [(t) => t.replace('border: 1px solid var(--rs-edge);', 'border: 1px solid #212121;') + '\nhtml[data-rs-custom] .edit-panel { border: 1px solid red; }\n'], report: /\.edit-panel \| border \| 1px solid #222222 -> 1px solid #212121/ },

  // Must NOT be reported
  { name: 'rule scoped under html[data-rs-custom]', file: 'assets/css/_edit.scss', edits: [(t) => t + '\nhtml[data-rs-custom] .edit-panel { color: red; }\n'] },
  { name: 'rule scoped under html[data-rs-theme=modern], in a list', file: 'assets/css/_edit.scss', edits: [(t) => t + '\nhtml[data-rs-theme="modern"] .a, html[data-rs-theme="modern"] .b { color: red; }\n'] },
  { name: 'var(--rs-edge) written as #222', file: 'assets/css/_edit.scss', edits: [replace('border: 1px solid var(--rs-edge);', 'border: 1px solid #222;')] },
  { name: 'rgba(var(--rs-ink-rgb), .5) written as rgba(34,34,34,.5)', file: 'assets/css/_buttons.scss', edits: [replace('rgba(var(--rs-ink-rgb), 0.5)', 'rgba(34, 34, 34, .5)')] },
  { name: 'var(--rs-shadow-panel) written as 6px 6px 0 0 #222', file: 'assets/css/_modal.scss', edits: [replace('box-shadow: var(--rs-shadow-panel);', 'box-shadow: 6px 6px 0 0 #222;')] },
  { name: 'var(--rs-paper) written as white', file: 'assets/css/_forms.scss', edits: [replace('background-color: var(--rs-paper);', 'background-color: white;')] },
  { name: 'var(--rs-shadow-box) written as 5px 5px #222', file: 'assets/css/_edit.scss', edits: [replace('box-shadow: var(--rs-shadow-box);', 'box-shadow: 5px 5px #222;')] },
  { name: 'fallback form var(--rs-x, fallback) uses the token value', file: 'assets/css/_edit.scss', edits: [replace('border: 1px solid var(--rs-edge);', 'border: 1px solid var(--rs-edge, #123456);')] },
  { name: 'colour notation only (#FFF, 0.5 vs .5)', file: 'assets/css/_edit.scss', edits: [replace('background-color: var(--rs-paper);', 'background-color: #FFFFFF;')] },
  { name: 'token swapped for its literal inside a scoped .vue block', file: 'components/events/EventForm.vue', edits: [replace(':deep(.multiselect) {\n    border: 1px solid var(--rs-edge) !important;', ':deep(.multiselect) {\n    border: 1px solid #222 !important;')] },
]

let failures = 0
const originals = new Map()
const read = (rel) => {
  if (!originals.has(rel)) originals.set(rel, readFileSync(join(app, rel), 'utf8'))
  return originals.get(rel)
}

// Untouched copy first: must be clean.
{
  const r = check({ appDir: app, files: [GLOBAL, ...VUE_FILES].map((f) => join(app, f)) })
  if (r.lines.length) {
    failures++
    console.log('FAIL  untouched copy is not clean:\n' + r.lines.slice(0, 5).join('\n'))
  } else console.log('ok    untouched copy: no differences')
}

for (const c of cases) {
  const touched = [{ rel: c.file, edit: c.edits[0] }]
  if (c.extra) touched.push({ rel: c.extra.file, edit: c.extra.edit })
  for (const t of touched) writeFileSync(join(app, t.rel), t.edit(read(t.rel)))
  let lines
  try {
    const target = c.file.endsWith('.vue') ? join(app, c.file) : join(app, GLOBAL)
    lines = check({ appDir: app, files: [target] }).lines
  } catch (e) {
    lines = ['(error) ' + e.message]
  }
  for (const t of touched) writeFileSync(join(app, t.rel), read(t.rel))
  const reported = lines.length > 0
  const mustReport = !!c.report
  let ok = reported === mustReport
  if (ok && mustReport && !lines.some((l) => c.report.test(l))) ok = false
  if (!ok) failures++
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${mustReport ? 'caught    ' : 'not flagged'} ${c.name}`)
  if (!ok) console.log('        ' + (lines.slice(0, 4).join('\n        ') || '(no output)'))
}

rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n${failures} self-test failure(s)` : `\nall ${cases.length + 1} self-test checks passed`)
process.exit(failures ? 1 : 0)
