# Converting a file to tokens, and proving classic is unchanged

Set `export THEME_PROOF_DIR=<folder>` once if the BASE build is not in the default place (`<tmp>/restarters-theme-proof`); it holds `base-build/`, the cached BASE compilations and `work-build/`.

1. Find the file's colours in `TOKEN-MAP.md` (generated from `token-map.json`): pick the token by ROLE (what the colour is for), never by value alone.
2. Replace only the colour: `border: 1px solid #222` -> `border: 1px solid var(--rs-edge)`. Keep the property, the width, `!important`, the selector and the order. Whole shadows become one token (`box-shadow: var(--rs-shadow-panel)`). Alpha: `rgba(var(--rs-ink-rgb), .5)`.
3. Do not touch Sass variables Bootstrap consumes (`_variables.scss`) or `@extend` lines.
4. Prove it, per file, in a few seconds: `npm run theme:check -- app/assets/css/_edit.scss` (any partial means the whole global stylesheet; a `.vue` path checks its `<style>` blocks). Zero differences or it is not done.
5. A difference prints as `file | at-rule | selector | property | base -> working`; fix the file until none are left. A declaration that only changed place prints `moved/reordered` with its old and new position. A changed `scoped`/`module`/`src`/`lang` on a `<style>` block prints as `<style> attributes`. An undefined token is also an error, and so is a `--rs-*` property declared anywhere but once in the `:root` block of `_tokens.scss` (a component or partial that sets one again would recolour everything below it, which resolved values cannot show).
6. Shrink the allowlist: `npm run theme:allowlist`, then `npx vitest run tests/theme` (new literals fail, and so does a stale allowlist).
7. Add a token only if a look needs to change something: define it in `_tokens.scss` with a classic value BASE compiles, then `node scripts/theme-proof/build-token-map.mjs` to refresh the map.
8. After a batch (not each file): `npm run theme:build-diff` does a full `nuxi generate` and compares every compiled CSS file with the BASE build. Never run two builds at once.
9. If you change anything under `scripts/theme-proof`, run `node scripts/theme-proof/selftest.mjs`: it plants mistakes (one-unit colour, wrong token, dropped `!important`, ...) and must catch every one.
10. Never git stash/checkout/reset in a shared worktree; commit your own files only.

## What the proof covers, and what it does not

- Covered: every declaration of the global stylesheet and of every `<style>` block, in order, with at-rule and selector; the block attributes; token definitions. `npx vitest run tests/theme` also fails on a `--rs-*` property declared outside the token file and on a new colour literal, including those in a template's `style`, `:style`, `fill`, `stroke` and `stop-color` attributes (counted as `file.vue#template` in the allowlist).
- Colours are compared to the channel (integers) and alpha to three decimals. Chromium paints `rgba(255,255,255,0.75)`, `0.7504` and `rgba(254.6,255,255,0.75)` as the same pixel (191,191,191 over black), so this loses nothing visible.
- Not covered: the `class` names a template uses (a swapped class changes which rule applies) and the markup itself. Those are reviewed by eye and by `npm run theme:shots`.
