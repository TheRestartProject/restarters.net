# shots.mjs: screenshot smoke test

Photographs two static builds of the client page by page and compares them
pixel for pixel with zero tolerance. It is a secondary check: `check.mjs` and
`build-diff.mjs` are stronger. It must be able to photograph the same build
twice with no differing pixel before a comparison means anything (`selfcheck`).

```
node scripts/theme-proof/shots.mjs capture --build-dir <dir> --label <label> [--only a,b] [--viewport 1440x900] [--concurrency 3] [--build]
node scripts/theme-proof/shots.mjs compare <labelA> <labelB>
node scripts/theme-proof/shots.mjs selfcheck [--build-dir <dir>]
npm run theme:shots -- <any of the above>
```

- Without `--build-dir`, a label starting with `base` uses `base-build` and any other label uses `work-build`.
- `--build` runs `NUXT_PUBLIC_API_BASE=http://localhost:8012 npx nuxi generate` and copies `.output/public` to `work-build` first (never over `base-build`; a lock folder stops two builds at once).
- Folders live under `THEME_PROOF_DIR` (default `/tmp/claude-1000/s/093528385557/scratchpad/theme-proof`): `base-build`, `work-build`, `shots/<label>/<viewport>/<name>.png`, and `shots/<a>-vs-<b>/summary.md` with diff images for pairs that differ.
- Needs the seeded API at `http://localhost:8012`, `playwright-core` (found in the client, the repo root, or the main checkout's `node_modules`), the Chromium 1248 download under `~/.cache/ms-playwright`, and ImageMagick's `compare` and `identify`.
- Capture, compare and the day: the seeded API computes "now" itself (in progress, upcoming, notification state) while the browser clock is pinned. Capture the base and the work builds on the same day, ideally with `selfcheck` first; a base from an earlier day can differ with no style change.
- A capture is a failure, not a picture, when: the navbar and account menu are missing on a signed-in page; the page's own marker (`expect` in `shots-pages.mjs`) is missing; a page error, failed or 4xx/5xx request on our own origin happened; the app's error page ('Internal Server Error', '#__nuxt-error') shows; a spinner is still turning; or the map moved during the screenshot. Each capture is tried up to 3 times; only a capture that fails every time is recorded in `failures.json`.
- `compare` fails (exit 1) when a label has no `meta.json`, no pair was compared, the two runs had different numbers of captures, or the pairs compared do not equal captures minus skipped.
- Exit codes: 0 ok; 1 a pixel differs, a capture failed, a file is missing or the comparison is incomplete; 2 usage or set-up error.
- Page list and scripted states: `shots-pages.mjs`. A state that cannot exist at a viewport (the date picker below lg) returns `'skip'` and is listed in the summary; both labels must skip it.

## Why it is deterministic

One fresh browser context per capture; deviceScaleFactor 1; en-GB, Europe/London; reduced motion plus CSS that removes animation, transition and caret; the clock fixed (`page.clock.setFixedTime`) at the middle of event 41 so "in progress" and relative times do not move; every request outside localhost answered with a 1x1 image (or an empty 204); requests settled, fonts loaded, images decoded after scrolling through the page, the focused element blurred (except in the focus state); full-page PNG. The language cookie is `en` and the cookie banner is pre-accepted except in `state-cookie-banner`.

## Sign-in

The token is kept by pinia-plugin-persistedstate in a cookie named `auth` holding `{"token": "..."}` (URL-encoded JSON). The script logs in through `/api/v2/auth/login` once per user per run and seeds that cookie.
