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
import { compareSheets } from './sheet-compare.mjs'

const GLOBAL = 'assets/css/restarters.scss'
const VUE_FILES = ['components/events/EventForm.vue', 'components/groups/GroupStats.vue', 'components/CookieConsent.vue', 'components/CollapsibleSection.vue', 'components/icons/IconAdmin.vue']

const tmp = mkdtempSync(join(tmpdir(), 'theme-selftest-'))
const app = join(tmp, 'app')
mkdirSync(join(app, 'assets'), { recursive: true })
cpSync(join(CLIENT, 'app/assets/css'), join(app, 'assets/css'), { recursive: true })
for (const f of VUE_FILES) {
  mkdirSync(join(app, f, '..'), { recursive: true })
  cpSync(join(CLIENT, 'app', f), join(app, f))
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


  // The template check: a colour that leaves a fill/stroke attribute must reappear, on the same element, through a rule that resolves to it.
  { name: 'template: class rule points at another token', file: 'components/events/EventForm.vue', edits: [replace('.rs-fill-accent {\n  fill: var(--rs-accent);', '.rs-fill-accent {\n  fill: var(--rs-ink);')], report: /<g class="rs-fill-accent"> \| fill \| #0394a6 -> \(rule \.rs-fill-accent gives #222222\)/ },
  { name: 'template: attribute removed, no class', file: 'components/events/EventForm.vue', edits: [replace('<g class="rs-fill-accent">', '<g>')], report: /<g> \| fill \| #0394a6 -> \(attribute removed, no class/ },
  { name: 'template: class moved to a different element', file: 'components/events/EventForm.vue', edits: [replace('<g class="rs-fill-accent">\n              <path d="M7.5', '<g>\n              <path class="rs-fill-accent" d="M7.5')], report: /<g> \| fill \| #0394a6 -> \(attribute removed, no class/ },
  { name: 'template: the rule sets a different property', file: 'components/events/EventForm.vue', edits: [replace('.rs-fill-accent {\n  fill: var(--rs-accent);', '.rs-fill-accent {\n  stroke: var(--rs-accent);')], report: /<g class="rs-fill-accent"> \| fill \| #0394a6 -> \(no class on the element has a rule/ },
  { name: 'template: the colour is still an attribute but different', file: 'components/events/EventForm.vue', edits: [replace('<g class="rs-fill-accent">', '<g fill="#0394a7">')], report: /<g> \| fill \| #0394a6 -> #0394a7/ },
  { name: 'template: rule in an unscoped block', file: 'components/icons/IconAdmin.vue', edits: [replace('<style scoped>', '<style>')], report: /<g class="rs-fill-accent"> \| fill \| #0394a6 -> \(no class on the element/ },
  { name: 'template: the rule is an important one', file: 'components/icons/IconAdmin.vue', edits: [replace('fill: var(--rs-accent);', 'fill: var(--rs-accent) !important;')], report: /<g class="rs-fill-accent"> \| fill/ },
  { name: 'template: the class also reaches an element that kept its own colour', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854"', '<ellipse class="rs-fill-accent" cx="4.854"')], report: /rule \.rs-fill-accent also reaches an element/ },
  { name: 'template: a weaker rule in the global stylesheet would now lose to the class', file: 'assets/css/_edit.scss', runOn: 'components/icons/IconAdmin.vue', edits: [(t) => t + '\ng { fill: #123456; }\n'], report: /<g class="rs-fill-accent"> \| fill \| #0394a6 -> \(rule \.rs-fill-accent would now beat global stylesheet: g\)/ },
  { name: 'template: a second rule in the same file with the same weight', file: 'components/icons/IconAdmin.vue', edits: [(t) => t.replace('</style>', '.rs-fill-accent { fill: #123456; }\n</style>')], report: /<g class="rs-fill-accent"> \| fill \| #0394a6 -> \(rule/ },
  { name: 'template: the element is bound at run time', file: 'components/icons/IconAdmin.vue', edits: [replace('<g class="rs-fill-accent">', '<g class="rs-fill-accent" v-bind="$attrs">')], report: /bound at run time/ },

  // The template check also sees colours BASE never had on an element, in any spelling.
  { name: 'template: a named fill added to an element that had none', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse fill="red" cx="4.854" cy=".162"')], report: /<ellipse> \| fill \| \(absent\) -> red/ },
  { name: 'template: a hex fill added to an element that had none', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse fill="#ff0000" cx="4.854" cy=".162"')], report: /<ellipse> \| fill \| \(absent\) -> #ff0000/ },
  { name: 'template: currentColor added to an element that had none', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse fill="currentColor" cx="4.854" cy=".162"')], report: /<ellipse> \| fill \| \(absent\) -> currentcolor/ },
  { name: 'template: a bound fill added to an element that had none', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse :fill="`#ff0000`" cx="4.854" cy=".162"')], report: /<ellipse> \| :fill \| \(absent\) -> `#ff0000`/ },
  { name: 'template: a stroke added to a group', file: 'components/icons/IconAdmin.vue', edits: [replace('<g class="rs-fill-accent">', '<g class="rs-fill-accent" stroke="blue">')], report: /<g class="rs-fill-accent"> \| stroke \| \(absent\) -> blue/ },
  { name: 'template: a colour in a style attribute added', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse style="fill: red" cx="4.854" cy=".162"')], report: /<ellipse> \| style:fill \| \(absent\) -> red/ },
  { name: 'template: a style binding added', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse :style="{ fill: c }" cx="4.854" cy=".162"')], report: /<ellipse> \| :style \| \(absent\) -> \{ fill: c \}/ },
  { name: 'template: an attribute that sets no colour added', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse data-x="1" cx="4.854" cy=".162"')] },
  { name: 'template: fill="none" added to an element that had none', file: 'components/icons/IconAdmin.vue', edits: [replace('<ellipse cx="4.854" cy=".162"', '<ellipse fill="none" cx="4.854" cy=".162"')], report: /<ellipse> \| fill \| \(absent\) -> none/ },

  // A font the classic page never names is an addition; one it names is not.
  { name: 'new @font-face nothing names', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n@font-face { font-family: "Zed Variable"; src: local("Arial"); }\n'] },
  { name: 'new @font-face named only inside a look scope', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n@font-face { font-family: "Zed Variable"; src: local("Arial"); }\nhtml[data-rs-theme="modern"] body { font-family: "Zed Variable", sans-serif; }\n'] },
  { name: 'new @font-face that a classic rule names', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n@font-face { font-family: "Zed Variable"; src: local("Arial"); }\n.q { font-family: "Zed Variable", sans-serif; }\n'], report: /font-family|\.q/ },
  { name: 'new @font-face for a family BASE already defines', file: 'assets/css/_edit.scss', edits: [(t) => t + '\n@font-face { font-family: "Asap"; src: local("Arial"); }\n'], report: /@font-face \| - \| font-family/ },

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
  { name: 'template: a stronger important rule already won over the attribute and still does', file: 'assets/css/_edit.scss', runOn: 'components/icons/IconAdmin.vue', edits: [(t) => t + '\ng { fill: #123456 !important; }\n'] },
  { name: 'template: a rule that cannot reach the element', file: 'assets/css/_edit.scss', runOn: 'components/icons/IconAdmin.vue', edits: [(t) => t + '\n.nowhere { fill: #123456; }\n'] },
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
    const target = c.runOn ? join(app, c.runOn) : c.file.endsWith('.vue') ? join(app, c.file) : join(app, GLOBAL)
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


// ------------------------------------------------------------ build comparison
// sheet-compare.mjs compares two builds' CSS by meaning. Each case gives BASE's
// and the working CSS (the entry stylesheet) and says whether a difference must
// be reported; a normalisation that hid a real change would fail the "must report" ones.
const sheetCases = [
  // Notation and restructuring that change nothing: must stay silent.
  { name: 'font-family quoting', base: '.a{font-family:Open Sans,sans-serif}', work: '.a{font-family:"Open Sans",sans-serif}' },
  { name: 'font-weight bold versus 700', base: '.a{font-weight:700}', work: '.a{font-weight:bold}' },
  { name: 'alpha 0.749 versus 0.75', base: '.a{color:rgba(255,255,255,.749)}', work: '.a{color:rgba(255,255,255,.75)}' },
  { name: 'keyframes name with a scope hash', base: '.a{animation:pulse-2c671b7e 1s}@keyframes pulse-2c671b7e{0%{opacity:.25}to{opacity:1}}', work: '.a{animation:pulse-1c3d67b1 1s}@keyframes pulse-1c3d67b1{0%{opacity:.25}to{opacity:1}}' },
  { name: 'keyframes from/to spelled as 0%/100%', base: '@keyframes k{from{opacity:0}to{opacity:1}}', work: '@keyframes k{0%{opacity:0}100%{opacity:1}}' },
  { name: 'selector list combined', base: '.a{color:red}.b{color:red}', work: '.a,.b{color:red}' },
  { name: 'selector list split', base: '.a,.b{color:red}', work: '.b{color:red}.a{color:red}' },
  { name: 'border shorthand restructured', base: '.a{border:1px solid #111;border-top:0;border-right:0;border-bottom:0}', work: '.a{border:0;border-left:1px solid #111}' },
  { name: 'border none versus longhands', base: '.a{border:1px solid #000;border-top:none;border-left:none}', work: '.a{border:none;border-right:1px solid #000;border-bottom:1px solid #000}' },
  { name: 'border-color longhands merged', base: '.a{border-top-color:#111;border-right-color:#222;border-bottom-color:#111;border-left-color:#222}', work: '.a{border-color:#111 #222}' },
  { name: 'margin longhands merged', base: '.a{margin-top:1px;margin-right:2px;margin-bottom:3px;margin-left:2px}', work: '.a{margin:1px 2px 3px}' },
  { name: 'rule split in two, same selector', base: '.a{color:red;margin:0}', work: '.a{color:red}.a{margin:0}' },
  { name: 'rule scoped to a look', base: '.a{color:red}', work: '.a{color:red}html[data-rs-custom] .a{color:blue}' },
  { name: 'verified SVG-fill class rule', base: '.a{color:red}', work: '.a{color:red}.rs-fill-accent[data-v-11111111]{fill:#0394a6}', verified: [{ sel: '.rs-fill-accent', prop: 'fill', val: '#0394a6' }] },
  { name: 'rule of a brand-new component', base: '.a{color:red}', work: '.a{color:red}.fresh[data-v-22222222]{display:flex}', newHashes: new Set(['22222222']) },
  { name: 'two rules swapped that cannot compete (different specificity)', base: '.a{color:red}.a.b{color:blue}', work: '.a.b{color:blue}.a{color:red}' },
  { name: 'two rules swapped that set the same value', base: '.a{color:red}.b{color:red}', work: '.b{color:red}.a{color:red}' },

  // Real changes, in the shapes the normalisations touch: must be reported.
  { name: 'border colour changed inside a restructured shorthand', base: '.a{border:1px solid #111;border-top:0}', work: '.a{border:0;border-left:1px solid #112;border-right:1px solid #111;border-bottom:1px solid #111}', report: /\.a \| border-left-color \| #111111 -> #111122/ },
  { name: 'border width changed inside a restructured shorthand', base: '.a{border:1px solid #111;border-top:0}', work: '.a{border:0;border-left:2px solid #111;border-right:1px solid #111;border-bottom:1px solid #111}', report: /border-left-width/ },
  { name: 'border-top restored in a restructured shorthand', base: '.a{border:1px solid #111;border-top:0}', work: '.a{border:1px solid #111}', report: /border-top-width/ },
  { name: 'selector dropped from a combined list', base: '.a{color:red}.b{color:red}.c{color:red}', work: '.a,.b{color:red}', report: /\.c \| color \| #ff0000 -> \(rule gone\)/ },
  { name: 'selector added to a combined list', base: '.a{color:red}', work: '.a,.b{color:red}', report: /\.b \| color \| \(absent\) -> #ff0000/ },
  { name: 'declaration lost in a split', base: '.a{color:red;margin:0}', work: '.a{color:red}.a{padding:0}', report: /\.a \| margin-top \| 0 -> \(absent\)/ },
  { name: 'alpha really changed (0.125 versus 0.13)', base: '.a{color:rgba(34,34,34,.125)}', work: '.a{color:rgba(34,34,34,.13)}', report: /\.a \| color/ },
  { name: 'quoted generic family is not the keyword', base: '.a{font-family:Asap,sans-serif}', work: '.a{font-family:Asap,"sans-serif"}', report: /font-family/ },
  { name: 'font-family really changed', base: '.a{font-family:Asap,sans-serif}', work: '.a{font-family:Asap,serif}', report: /font-family/ },
  { name: 'font-weight really changed', base: '.a{font-weight:700}', work: '.a{font-weight:600}', report: /font-weight \| 700 -> 600/ },
  { name: '!important lost in a restructure', base: '.a{color:red !important}', work: '.b{color:red}.a{color:red}', report: /\.a \| color \| #ff0000 !important -> #ff0000/ },
  { name: 'keyframes with a changed step', base: '@keyframes pulse-2c671b7e{0%{opacity:.25}}', work: '@keyframes pulse-1c3d67b1{0%{opacity:.5}}', report: /@keyframes pulse \| 0% \| opacity/ },
  { name: 'keyframes under a different name are not matched by their hash', base: '@keyframes pulse-2c671b7e{0%{opacity:.25}}', work: '@keyframes blink-1c3d67b1{0%{opacity:.25}}', report: /keyframes (pulse|blink)/ },
  { name: 'later rule with the same selector no longer wins', base: '.a{color:red}.a{color:blue}', work: '.a{color:red}', report: /^final value \| - \| \.a \| color \| #0000ff -> #ff0000/ },
  { name: 'two rules of equal weight and different value swapped', base: '.a{color:red}.b{color:blue}', work: '.b{color:blue}.a{color:red}', report: /^order \| - \| \.a \| color/ },
  { name: 'a rule unknown to BASE is not an addition', base: '.a{color:red}', work: '.a{color:red}.x{color:blue}', report: /\.x \| color \| \(absent\)/ },
  { name: 'a scoped rule of an old component is not an addition', base: '.a{color:red}', work: '.a{color:red}.fresh[data-v-33333333]{display:flex}', newHashes: new Set(['22222222']), report: /\.fresh\[data-v\]/ },
  { name: 'a new component adds a value to a selector an old component has', base: '.a[data-v-11111111]{color:red}', work: '.a[data-v-11111111]{color:red}.a[data-v-22222222]{color:blue}', newHashes: new Set(['22222222']), report: /\.a\[data-v\] \| color \| #ff0000 -> #0000ff \/ #ff0000|color/ },
  { name: 'new @font-face nothing names (build)', base: '.a{color:red}', work: '.a{color:red}@font-face{font-family:Zed;src:local(Arial)}' },
  { name: 'new @font-face that a classic rule names (build)', base: '.a{color:red}', work: '.a{color:red;font-family:Zed}@font-face{font-family:Zed;src:local(Arial)}', report: /font-family/ },
  { name: 'new @font-face named only in a look scope (build)', base: '.a{color:red}', work: '.a{color:red}@font-face{font-family:Zed;src:local(Arial)}html[data-rs-theme=modern] body{font-family:Zed}' },
  { name: 'an @font-face whose src changed', base: '@font-face{font-family:Asap;src:url(a.woff2)}', work: '@font-face{font-family:Asap;src:url(b.woff2)}', report: /font-family|src/ },
  { name: 'a verified SVG rule with another value', base: '.a{color:red}', work: '.a{color:red}.rs-fill-accent[data-v-11111111]{fill:#0394a7}', verified: [{ sel: '.rs-fill-accent', prop: 'fill', val: '#0394a6' }], report: /rs-fill-accent/ },
  { name: 'a verified SVG rule with a second declaration', base: '.a{color:red}', work: '.a{color:red}.rs-fill-accent[data-v-11111111]{fill:#0394a6;stroke:red}', verified: [{ sel: '.rs-fill-accent', prop: 'fill', val: '#0394a6' }], report: /rs-fill-accent/ },
  { name: 'a rule that only looks look-scoped', base: '.a{color:red}', work: '.a{color:red}.x html[data-rs-custom] .a{color:blue}', report: /data-rs-custom/ },
  { name: 'margin changed inside a merged shorthand', base: '.a{margin-top:1px;margin-right:2px;margin-bottom:3px;margin-left:2px}', work: '.a{margin:1px 2px 4px}', report: /margin-bottom \| 3px -> 4px/ },
]

// Cases of several stylesheets: base and work are [[file name, css]]; maps give
// the component file of each scope hash on each side.
const maps = (o) => ({ base: new Map(Object.entries(o.base || {})), work: new Map(Object.entries(o.work || {})) })
const same = { aaaaaaaa: 'components/A.vue', bbbbbbbb: 'components/B.vue' }
const multiCases = [
  // Which component a rule belongs to is part of what is compared.
  { name: 'a rule moved to another component (scope hash changed)', base: [['A.1.css', '.d[data-v-aaaaaaaa]{font-size:1.5rem}'], ['B.1.css', '.d[data-v-bbbbbbbb]{font-size:1.7rem}']], work: [['A.1.css', '.d[data-v-bbbbbbbb]{font-size:1.5rem}'], ['B.1.css', '.d[data-v-bbbbbbbb]{font-size:1.7rem}']], hashes: { base: same, work: same }, report: /\.d\[data-v\] \{components\/A\.vue\} \| font-size \| 1\.5rem -> \(rule gone\)/ },
  { name: 'a component edited: its scope hash changes, the component does not', base: [['A.1.css', '.d[data-v-aaaaaaaa]{font-size:1.5rem}']], work: [['A.2.css', '.d[data-v-cccccccc]{font-size:1.5rem}']], hashes: { base: same, work: { cccccccc: 'components/A.vue' } } },
  { name: 'one component takes a value another component has for the same selector', base: [['A.1.css', '.d[data-v-aaaaaaaa]{font-size:1.5rem}'], ['B.1.css', '.d[data-v-bbbbbbbb]{font-size:1.7rem}']], work: [['A.1.css', '.d[data-v-aaaaaaaa]{font-size:1.7rem}'], ['B.1.css', '.d[data-v-bbbbbbbb]{font-size:1.7rem}']], hashes: { base: same, work: same }, report: /\.d\[data-v\] \{components\/A\.vue\} \| font-size \| 1\.5rem -> 1\.7rem/ },
  { name: 'two components with the same selector and values, unchanged', base: [['A.1.css', '.d[data-v-aaaaaaaa]{font-size:1.5rem}'], ['B.1.css', '.d[data-v-bbbbbbbb]{font-size:1.7rem}']], work: [['B.2.css', '.d[data-v-bbbbbbbb]{font-size:1.7rem}'], ['A.2.css', '.d[data-v-aaaaaaaa]{font-size:1.5rem}']], hashes: { base: same, work: same } },
  { name: 'an unscoped rule in one stylesheet takes the value of another stylesheet', base: [['X.1.css', '.a{color:red}'], ['Y.1.css', '.a{color:blue}']], work: [['X.2.css', '.a{color:blue}'], ['Y.2.css', '.a{color:blue}']], report: /\.a \{X\} \| color \| #ff0000 -> #0000ff/ },
  // Order is compared in every stylesheet, not only the entry one.
  { name: 'two rules of equal weight swapped in a component stylesheet', base: [['A.1.css', '.u[data-v-aaaaaaaa]{color:red}.v[data-v-aaaaaaaa]{color:blue}']], work: [['A.1.css', '.v[data-v-aaaaaaaa]{color:blue}.u[data-v-aaaaaaaa]{color:red}']], hashes: { base: same, work: same }, report: /^order \| - \| \.u\[data-v\] \{components\/A\.vue\} \| color/ },
  { name: 'a later rule dropped in a component stylesheet', base: [['A.1.css', '.u[data-v-aaaaaaaa]{color:red}.u[data-v-aaaaaaaa]{color:blue}']], work: [['A.1.css', '.u[data-v-aaaaaaaa]{color:red}']], hashes: { base: same, work: same }, report: /^final value \| - \| \.u\[data-v\] \{components\/A\.vue\} \| color \| #0000ff -> #ff0000/ },
  { name: 'rules of different stylesheets are not ordered against each other', base: [['X.1.css', '.a{color:red}'], ['Y.1.css', '.b{color:blue}']], work: [['Y.2.css', '.b{color:blue}'], ['X.2.css', '.a{color:red}']] },
  // A shorthand and the longhand it resets: their order decides the result.
  { name: 'shorthand moved after its longhand in one rule', base: [['entry.1.css', '.a{animation:p 1s ease-out;animation-iteration-count:infinite}']], work: [['entry.1.css', '.a{animation-iteration-count:infinite;animation:p 1s ease-out}']], report: /^order within a selector \| - \| \.a \| animation was before animation-iteration-count/ },
  { name: 'background and background-color swapped in one rule', base: [['entry.1.css', '.a{background:#111;background-color:#222}']], work: [['entry.1.css', '.a{background-color:#222;background:#111}']], report: /background was before background-color/ },
  { name: 'font and line-height swapped', base: [['entry.1.css', '.a{font:12px Asap;line-height:2}']], work: [['entry.1.css', '.a{line-height:2;font:12px Asap}']], report: /font was before line-height/ },
  { name: 'shorthand and longhand in two rules of one selector swapped', base: [['entry.1.css', '.a{animation-iteration-count:infinite}.a{animation:p 1s}']], work: [['entry.1.css', '.a{animation:p 1s}.a{animation-iteration-count:infinite}']], report: /animation-iteration-count was before animation, now after it/ },
  { name: 'shorthand moved in a component stylesheet', base: [['A.1.css', '.a[data-v-aaaaaaaa]{transition:all 1s;transition-delay:2s}']], work: [['A.1.css', '.a[data-v-aaaaaaaa]{transition-delay:2s;transition:all 1s}']], hashes: { base: same, work: same }, report: /transition was before transition-delay/ },
  { name: 'shorthand then longhand kept, rule split in two', base: [['entry.1.css', '.a{animation:p 1s;animation-iteration-count:infinite}']], work: [['entry.1.css', '.a{animation:p 1s}.a{animation-iteration-count:infinite}']] },
  { name: 'two longhands of one family swapped', base: [['entry.1.css', '.a{animation-name:p;animation-duration:1s}']], work: [['entry.1.css', '.a{animation-duration:1s;animation-name:p}']] },
]

for (const c of multiCases) {
  const mk = (list) => list.map(([name, css]) => ({ name, css, entry: /^entry\./.test(name) }))
  const r = compareSheets({ base: mk(c.base), work: mk(c.work), tokens: {}, baseEntry: [], hashFiles: maps(c.hashes || {}) })
  const reported = r.differences.length > 0
  let ok = reported === !!c.report
  if (ok && c.report && !r.differences.some((l) => c.report.test(l))) ok = false
  if (!ok) failures++
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${c.report ? 'caught    ' : 'not flagged'} build: ${c.name}`)
  if (!ok) console.log('        ' + (r.differences.slice(0, 4).join('\n        ') || '(no output)'))
}

for (const c of sheetCases) {
  const mk = (css) => [{ name: 'entry.css', css, entry: true }]
  const r = compareSheets({ base: mk(c.base), work: mk(c.work), tokens: {}, baseEntry: [], verified: c.verified || [], newHashes: c.newHashes || new Set() })
  const reported = r.differences.length > 0
  let ok = reported === !!c.report
  if (ok && c.report && !r.differences.some((l) => c.report.test(l))) ok = false
  if (!ok) failures++
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${c.report ? 'caught    ' : 'not flagged'} build: ${c.name}`)
  if (!ok) console.log('        ' + (r.differences.slice(0, 4).join('\n        ') || '(no output)'))
}

rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n${failures} self-test failure(s)` : `\nall ${cases.length + multiCases.length + sheetCases.length + 1} self-test checks passed`)
process.exit(failures ? 1 : 0)
