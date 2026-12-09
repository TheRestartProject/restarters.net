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
- `--build` runs `npx nuxi generate` with `NUXT_PUBLIC_API_BASE` set to `THEME_SHOTS_API` and copies `.output/public` to `work-build` first (never over `base-build`; a lock folder stops two builds at once).
- Folders live under `THEME_PROOF_DIR` (default `<tmp>/restarters-theme-proof`): `base-build`, `work-build`, `shots/<label>/<viewport>/<name>.png`, and `shots/<a>-vs-<b>/summary.md` with diff images for pairs that differ.
- Needs, to be useful at all: a running API with seeded data in which the records below exist and the users can sign in; both builds (base and work) generated against that same API; and captures of the two builds taken on the same day, because the API decides what is "in progress". Also `playwright-core`, a Chromium, and ImageMagick's `compare` and `identify`.

Settings (environment variables; the defaults match the documented local Docker stack):

| Variable | Default | Meaning |
| --- | --- | --- |
| `THEME_SHOTS_API` | `http://localhost:8001` | API the builds are generated against and the captures sign in to |
| `THEME_SHOTS_PASSWORD` | `passw0rd` | Password of the three users |
| `THEME_SHOTS_HOST` / `_ADMIN` / `_VOLUNTEER` | `host@test.net` / `jane@bloggs.net` / `volunteer@test.net` | Sign-in addresses |
| `THEME_SHOTS_GROUP` | `1` | A group |
| `THEME_SHOTS_EVENT_LIVE` | `41` | An event in progress, with items; its middle is the pinned clock |
| `THEME_SHOTS_EVENT_PAST` | `8` | A finished event, with statistics |
| `THEME_SHOTS_EVENT_NEXT` | `42` | An upcoming event |
| `THEME_SHOTS_NETWORK` | `1` | A network |
| `THEME_SHOTS_PLAYWRIGHT` | unset | Path to `playwright-core`; otherwise `client/node_modules`, then the repository root's |
| `THEME_SHOTS_CHROMIUM` | unset | Chromium executable; otherwise Playwright's default, then the newest under `~/.cache/ms-playwright` |
| `THEME_PROOF_DIR` | `<tmp>/restarters-theme-proof` | Where builds and captures live |

Page names follow the record ids (`party-view-41`), so use the same values for both captures.
- Capture, compare and the day: the seeded API computes "now" itself (in progress, upcoming, notification state) while the browser clock is pinned. Capture the base and the work builds on the same day, ideally with `selfcheck` first; a base from an earlier day can differ with no style change.
- A capture is a failure, not a picture, when: the navbar and account menu are missing on a signed-in page; the page's own marker (`expect` in `shots-pages.mjs`) is missing; a page error, failed or 4xx/5xx request on our own origin happened; the app's error page ('Internal Server Error', '#__nuxt-error') shows; a spinner is still turning; or the map moved during the screenshot. Each capture is tried up to 3 times; only a capture that fails every time is recorded in `failures.json`.
- `compare` fails (exit 1) when a label has no `meta.json`, no pair was compared, the two runs had different numbers of captures, or the pairs compared do not equal captures minus skipped.
- Exit codes: 0 ok; 1 a pixel differs, a capture failed, a file is missing or the comparison is incomplete; 2 usage or set-up error.
- Page list and scripted states: `shots-pages.mjs`. A state that cannot exist at a viewport (the date picker below lg) returns `'skip'` and is listed in the summary; both labels must skip it.

## Why it is deterministic

One fresh browser context per capture; deviceScaleFactor 1; en-GB, Europe/London; reduced motion plus CSS that removes animation, transition and caret; the clock fixed (`page.clock.setFixedTime`) at the middle of the live event (`THEME_SHOTS_EVENT_LIVE`) so "in progress" and relative times do not move; every request outside localhost answered with a 1x1 image (or an empty 204); requests settled, fonts loaded, images decoded after scrolling through the page, the focused element blurred (except in the focus state); full-page PNG. The language cookie is `en` and the cookie banner is pre-accepted except in `state-cookie-banner`.

## Sign-in

The token is kept by pinia-plugin-persistedstate in a cookie named `auth` holding `{"token": "..."}` (URL-encoded JSON). The script logs in through `/api/v2/auth/login` once per user per run and seeds that cookie.
