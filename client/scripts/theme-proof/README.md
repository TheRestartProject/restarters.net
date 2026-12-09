# Proving that a refactor of the stylesheets changed nothing

These tools compare the working tree with an earlier commit (BASE) and report every difference in what the classic look renders. They are for a refactor that must not change how the pages look: converting values to tokens, splitting or moving styles, upgrading Sass or Bootstrap. They are not part of the test suite, because a deliberate restyle of the classic look would fail them.

## What was proven, and when

The conversion of the client's colours to `--rs-*` tokens was proven against commit `c17a1c469`, at commit `cb7f79860` on branch `nuxt-themes`:

- per file (`npm run theme:check`): 151 files, 0 differences;
- the built stylesheets (`npm run theme:build-diff`): 0 differences;
- screenshots (`npm run theme:shots`): 181 pairs; the only ones that differed were the two pages that gained a new panel (the Appearance panel on the profile's Account tab and the Look card on the group edit page), and both were identical with the panel taken out of the page.

That proof is finished and is not repeated. Later commits legitimately add styles (the offline screens, the status tokens), so comparing today's tree with `c17a1c469` lists those additions as differences or notes. That is expected; it is not a regression.

## Proving a future refactor

1. Pick BASE: the commit just before the refactor, with the classic look as you want to keep it. Export it: `export THEME_PROOF_BASE=<commit>`. Without it the tools use `c17a1c469`, which is only useful for the comparison above. Every proof reads BASE from git, so the commit must be in this clone.
2. Do the refactor, then run `npm run theme:check` (a minute or two for the whole tree; pass a file to check only that one). Zero differences, or each one explained.
3. Run `npm run theme:build-diff`. It needs a production build of BASE in `$THEME_PROOF_DIR/base-build` (`nuxi generate` from a clean checkout of BASE, copied from `.output/public`); write the commit id into `base-build/.built-from` and the tool refuses a base build made from another commit. Use a `THEME_PROOF_DIR` of its own for each BASE: the cached BASE compilations and builds in it belong to one commit.
4. For anything that depends on layout, capture screenshots of BASE and of the working tree on the same day and compare them (`npm run theme:shots`, see `SHOTS.md`).
5. Selectors and rules the refactor adds on purpose show up as differences; list them in the pull request and say why. Anything that looks classic and differs is a mistake.
6. If you change the tools themselves, run `node scripts/theme-proof/selftest.mjs`: it plants mistakes and must catch every one.

The guards in `tests/theme` are separate and always run: tokens defined, none declared outside `_tokens.scss`, no new colour literal, the Bootstrap map, and the modern look's rules and contrast pairs.

## Converting a file to tokens

Set `export THEME_PROOF_DIR=<folder>` once if the BASE build is not in the default place (`<tmp>/restarters-theme-proof`); it holds `base-build/`, the cached BASE compilations and `work-build/`.

1. Find the file's colours in `TOKEN-MAP.md` (generated from `token-map.json`): pick the token by ROLE (what the colour is for), never by value alone.
2. Replace only the colour: `border: 1px solid #222` -> `border: 1px solid var(--rs-edge)`. Keep the property, the width, `!important`, the selector and the order. Whole shadows become one token (`box-shadow: var(--rs-shadow-panel)`). Alpha: `rgba(var(--rs-ink-rgb), .5)`.
3. Do not touch Sass variables Bootstrap consumes (`_variables.scss`) or `@extend` lines.
4. Prove it, per file, in a few seconds: `npm run theme:check -- app/assets/css/_edit.scss` (any partial means the whole global stylesheet; a `.vue` path checks its `<style>` blocks and its template's colours). Zero differences or it is not done.
5. A difference prints as `file | at-rule | selector | property | base -> working`; fix the file until none are left. A declaration that only changed place prints `moved/reordered` with its old and new position. A changed `scoped`/`module`/`src`/`lang` on a `<style>` block prints as `<style> attributes`. An undefined token is also an error, and so is a `--rs-*` property declared anywhere but once in the `:root` block of `_tokens.scss` (a component or partial that sets one again would recolour everything below it, which resolved values cannot show).
6. Shrink the allowlist: `npm run theme:allowlist`, then `npx vitest run tests/theme` (new literals fail, and so does a stale allowlist).
7. Add a token only if a look needs to change something: define it in `_tokens.scss`, give it a modern value in the first block of `_theme-modern.scss`, and add a line to "Tokens added after the conversion" in `TOKEN-MAP.md`. A classic value BASE never compiled is reported by `theme:check` as a note, not a difference. Do not rerun `build-token-map.mjs`: it maps literals, and the tree has none left.
8. After a batch (not each file): `npm run theme:build-diff` does a full `nuxi generate` and compares every compiled CSS file with the BASE build (`--no-build` reuses `work-build`). Never run two builds at once.
9. If you change anything under `scripts/theme-proof`, run `node scripts/theme-proof/selftest.mjs`: it plants mistakes (one-unit colour, wrong token, dropped `!important`, ...) and must catch every one.
10. Never git stash/checkout/reset in a shared worktree; commit your own files only.

## What the proof covers, and what it does not

"Classic is unchanged" rests on three proofs. Re-run all of them after any refactor of a stylesheet, a template's colours or the proof tooling.

| Proof | Command | What it reads | Needs |
| --- | --- | --- | --- |
| 1. Per file | `npm run theme:check` | Every declaration of the global stylesheet and of every `<style>` block, in order, with at-rule and selector; the block attributes (`scoped`, `module`, `src`, `lang`); the colours that left a template attribute | nothing but the repository (BASE is read from git) |
| 2. Whole build | `npm run theme:build-diff` | Every compiled CSS file of a production build against BASE's | `THEME_PROOF_DIR` with `base-build/`; `work-build/` is made by the command itself (a full `nuxi generate`) or, with `--no-build`, taken as it is |
| 3. Screenshots | `npm run theme:shots -- capture --label base-today --build-dir <base-build>`, the same for `work-today` and `<work-build>`, then `npm run theme:shots -- compare base-today work-today` | Every page and state in `shots-pages.mjs`, pixel for pixel | a seeded API (`THEME_SHOTS_API`, default `http://localhost:8001`; see `SHOTS.md` for the variables and what the comparison needs) |
| Guards | `npx vitest run tests/theme` | Tokens defined, none declared outside `_tokens.scss`, no new colour literal, the Bootstrap map, the modern look | nothing |
| The proofs themselves | `node scripts/theme-proof/selftest.mjs` | Plants mistakes and requires each to be reported | nothing |

Take the BASE captures on the same day as the working ones, back to back: the seeded API computes "now" itself (what is in progress, what is upcoming), so a BASE capture from an earlier day differs with no style change. Rebuild `work-build` from the exact tree you are proving, and never while another build is running.

**1. Per file (`check.mjs`).** Colours are compared to the channel (integers) and alpha to three decimals; Chromium paints `0.75` and `0.7504` the same. A `--rs-*` property declared anywhere but once in `_tokens.scss` is an error, and so is an undefined token. The template check (`template-check.mjs`) reads each `.vue` template as well: everything on an element that can set a colour (`fill`, `stroke`, `stop-color`, `flood-color`, `lighting-color` and colour-bearing declarations of a `style` attribute, whether hex, named, `currentColor` or a bound `:fill`/`:style`/`v-bind`) must be the same as in BASE on the paired element, and an element BASE did not have may carry none. A hard-coded hex or rgb colour that disappeared from such an attribute must have been replaced on the same element by a class whose rule in that file's scoped `<style>` gives the same colour for the same property. The rule must reach no other element of the template, and no other rule that could reach the element (this file's blocks, the global stylesheet, other components' unscoped blocks) may be one the class rule would now beat: an attribute is the weakest declaration there is, so any rule that reached the element in BASE overrode it, and a stronger class rule would change the colour. Ancestors outside the template are taken from the markup that uses the component (found by tag name, pages inside the layouts' `<slot />`, `<Teleport to="body">` ending at `<body>`); where that cannot be known the rule counts as "could reach". Rules verified this way are not reported as additions. A new `@font-face` for a family no classic rule (or token) names is an addition too.

**2. Whole build (`build-diff.mjs`, `sheet-compare.mjs`).** Compares meaning, not spelling: selector lists are split; border (and its side, width, style, colour forms), margin and padding are expanded to longhands and the value that wins inside the rule is compared, with `!important`; colours (alpha to 8 bits), `font-weight` keywords and `font-family` quoting are canonicalised; scope hashes in `@keyframes` names are removed. Every rule belongs to a unit: the component file its scope hash names (the hash changes with the file's source, so it is mapped to the file through sha256(path + source) of BASE and of every version of the tree since), or, for a rule with no scope hash, the stylesheet it is in (stylesheets are paired by name, and where several share a name by what they hold). Nothing is pooled across units, so a rule moved to another component, or one component taking a value another still has, is a difference. Per unit the set of values per (at-rule, selector, longhand) must match, the final winning value must match, and two rules of equal specificity and importance that give different values and swapped places are reported, in every stylesheet. The shorthands that are not expanded (`animation`, `background`, `font`, `flex`, `transition`, `gap`, `inset`, `all` and so on) are keyed by their own name, so for each selector the order of a shorthand and a longhand it resets (in one rule or across rules) must be the one BASE has. Listed separately and not counted as differences: rules scoped to `html[data-rs-custom]` or `html[data-rs-theme]`, the SVG-fill class rules the template check verified, `@font-face` for a family no classic rule names, and rules of a component file BASE does not have (found by its scope hash) whose selector BASE never had.

**3. Screenshots (`shots.mjs`).** Zero differing pixels is the bar. `state-profile-account-tab` photographs the Account tab, where the new Appearance panel sits, so it differs from BASE by design; `state-profile-account-tab-without-appearance` takes that panel out of the page and must be identical (it shows that the rest of the tab, and its spacing, is unchanged). A difference is either a conversion mistake (fix it), a flaky capture (prove it: capture that page twice from the same build and compare), or an intended addition (list it).

**What none of it covers:**
- The markup itself and the `class` names a template uses, apart from the colour attributes above. A swapped class changes which rule applies; that is caught only by the screenshots and by review.
- Anything the screenshots do not photograph: pages and states missing from `shots-pages.mjs`, other viewports than the one captured, hover and focus states beyond those scripted, other data than the seeded API holds, and the language other than English.
- Values set at run time: inline styles built in script, colours from the API (a group's own theme), anything a script writes to `document.documentElement`.
- Rules reaching an element through an ancestor the proof cannot see (a component used by `<component :is>`, or rendered inside a library component whose own markup has the class), and `class` bound inside a `v-bind` object.
- The build comparison merges the rules of one unit that share a selector (one component's, or one stylesheet's), so it cannot see one block of a component losing a declaration another block of the same component still has; it keeps only the winner when one rule sets a longhand twice (a deliberate fallback pair would be judged by its last value); it does not expand shorthands other than border, margin and padding, so a minifier that merges others would show as a difference to be explained, and the order check covers only the shorthand/longhand families it lists; the order between stylesheets (which one loads later) and between a scoped and an unscoped rule of different units is not compared; a stylesheet it cannot pair with a BASE one is a new one and its unscoped rules are differences.
- Font files, images and anything else that is not CSS.
