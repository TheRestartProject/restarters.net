# Usage instrumentation → flow mining → AI test-coverage analysis

Status: **design v3** (2026-12-03). Phase 1, capture, is built; the later
phases are future work. Decisions by Edward marked ✔.

v3 follows the December 2026 review with the Restart Project:

- Browser events go to our own endpoint and into Loki with the server's
  request log, as on Freegle, instead of through Matomo. Matomo is retired
  from this design; the Nuxt client does not load it. ✔
- The analytics question on the cookie banner is an explicit yes or no,
  with neither answer chosen in advance. ✔
- Phase 1 only captures. Nothing analyses the data until there is some. ✔
- Session recording (video) is not needed. ✔

An executed matching dry-run accompanies this design: see
`usage-instrumentation-worked-example.md` and the runnable prototype in
`flowmine-demo/` (mined group-create correctly matched to group.test.js with
duplicate avoided; uncovered registration flow detected and a candidate spec
generated). It predates the Nuxt client but the matching approach carries over.

## Goal

Capture the flows real users actually perform (client actions + API calls),
mine them into canonical flows, compare against the existing test estate
(Playwright / PHPUnit API / Vitest), and have an AI produce the missing
golden-flow tests — ranked by real usage, validated by a round-trip gate
before any generated test is trusted. The same data answers simpler
questions too: which features are used, by how many groups, and where people
give up.

## What is captured (phase 1)

Two streams, joined by one browser session id.

**Server: every request, for everyone.** `App\Http\Middleware\RecordApiUsage`
(first in the `api` and `web` middleware groups) writes one line per request
after the response has gone: the route pattern (`/api/v2/groups/{id}`, never
the URL, so no ids, query strings or `api_token`), the method the route
answered and the method sent (Laravel applies `_method` overrides before any
middleware), the status and the time taken. No IP address. Only requests that
match a route are logged; a request for an API path that doesn't exist is
left to the nginx access log. This is
route-level operational logging under legitimate interest. Only when the
request carries the `X-Session-ID` header, which the client sends only for
visitors who said yes to analytics, are the session id and user id added.

**Browser: page views, clicks, field changes and form submits, only with analytics consent.**
`client/app/utils/usageLog.js`, wired in by `client/app/plugins/usage-log.client.ts`:

- `page_view`: the route pattern (`/group/view/:id()`), route name and the
  pattern navigated from.
- `click`, on interactive elements only (links, buttons, ARIA buttons/tabs/
  menu items, fields, labels): tag, id, `data-testid`, ARIA role, Vue component
  name, a label (button text or `aria-label`/`title`; a link's or field's own
  text is never taken, as it can be a name or what was typed), and the route
  a link leads to (`/party/invite/:code()`, resolved by the router, never the
  path, which can hold an invite code) or, off the site, `external:<host>`. A
  link the router does not know is dropped.
- `change`, when a field's value changes (fields outside a form, such as
  filters and searches, only show up here): the field's key, whether it is
  filled, and what it holds if the field is public (below).
- `submit`: the form's `data-testid`/id/name/component, the keys of the
  fields that were filled in, and what was typed into its public fields.
  Custom pickers (`role="combobox"` with `data-value`, as in the device form)
  and rich-text editors count as fields.

**Which fields have what was typed recorded** ✔. `client/app/utils/usageFields.json`
lists every form field in the client as recorded or not, in groups that each
give the reason; it is the one place to read every decision
(`usageFields.js` holds the rules that apply it). A field's key is its `data-testid`, else an id
bootstrap-vue-next did not generate, else its name. The rule: record what is
typed into fields that other members or the public can see anyway (group,
event and repair details, a person's profile) and non-personal choices
(filters, settings, admin reference data); never passwords, email addresses
or other private details. Hard rules win over the list: password, email,
phone, hidden and file inputs, read-only and disabled fields, keys containing
a private word (`pass`, `mail`, `phone`, `tel`, `contact`, `gender`, `birth`,
`dob`, `invite` and others, matched anywhere in the key), and values that look
like an email address however written, are never recorded. Inside a form, a
`change` carries a value only for a choice (select, tick box, picker): typed
text goes only with the submit, so text typed and deleted before saving is
never sent. Outside a form (filters and searches) public values go with each
`change`. A rich-text editor is keyed only by the `data-testid` on its own
root (`data-usage-editor`). A field not in the list records only filled or empty, so a
new field stays private until someone decides, and
`client/tests/utils/usageFields.spec.js` scans every `.vue` file and fails
when a field is unclassified or an entry no longer matches a field. Omitted
fields include group email and phone (on the group page, but email addresses
are never kept and the phone is often a person's mobile), device notes and
reference (not shown on any page or in the export), people's age and gender,
invite address lists and messages, admin searches for people, and read-only
links that hold private calendar keys.

Events are queued and sent in batches (20 at most, after 5 seconds, or when
the tab is hidden or closed, with `fetch` keepalive) to
`POST /api/v2/usage/events` (`UsageController`), with the session id and,
for a signed-in visitor, their token. The server checks everything again:
only known fields, each against a narrow pattern. It keeps a value only for
a field that `usageFields.json` lists as recorded (it reads the same file,
which ships in the Fly image with the rest of `client/app`; without the file
it keeps none), and drops it again for keys containing a private word (the
same list as the client's, which a test checks). Values are cut to 500
characters, at most 2KB of them are kept from one event and 16KB from one
batch, and email addresses however written and runs of 6 or more digits
however separated are replaced (a whole value that is a date, a time or a
coordinate with at most 8 decimals is kept). Batches are at most 50 events
and 64KB, 60 a minute per browser session and 120 a minute per address, so a
venue's wifi is covered and making up session ids gains nothing. It answers
204 and writes nothing without a valid session id or while logging is
switched off.

**Disk.** The usage log shares the `/var/log` volume with nginx, Laravel and
the database backups, and the intake is public. `UsageLog` writes at most
200MB a day across its files (`restarters.usage_logging.daily_bytes`); past
that it drops lines and writes one `budget-<date>.log` line saying so.
`docker/usage-log-cleanup.sh` runs hourly from cron: it deletes files over 14
days old, then the oldest files until the folder is under 1GB.

**Session id.** A random UUID in `sessionStorage`
(`restarters_usage_session`): one per tab, gone when the tab closes. It goes
on every API request (`BaseAPI` `getHeaders`) and with every batch of events,
so the two streams join. Saying no later, or reopening the cookie settings,
drops the queue and the id at once. The consent cookie is read afresh before
anything is recorded or sent and before the header is added, and again when
a tab comes to the front, so a No (or a Yes) in one tab counts in the others
straight away.

## Architecture

```
Nuxt client                                  Laravel
  utils/usageLog.js                            RecordApiUsage middleware
    page_view / click / change / submit ──►    (every request, route level;
    POST /api/v2/usage/events                   session + user id only with
    (only with analytics consent)               the X-Session-ID header)
  BaseAPI: X-Session-ID on every call ──────►  UsageController (events)
                                                       │
                                     App\Services\UsageLog: JSON lines
                                     storage/logs/usage/{api,client}-YYYY-MM-DD.log
                                     (Fly: /var/log/laravel/usage on the volume;
                                      at most 200MB a day; files deleted
                                      after 14 days or past 1GB)
                                                       │
                                     Grafana Alloy 1.4.2, under supervisord
                                     (docker/alloy-run.sh, docker/alloy-usage.alloy)
                                                       │
                                     restarters-loki: Fly app with no public
                                     address, Loki 3.0, one volume, 90-day
                                     retention (fly-loki.toml)
                                                       │
                                     flowmine (phase 2+, future)
```

Each line is `{"timestamp", "labels": {"app", "source", "event_type"},
"message": {...}}`. Alloy turns the labels into Loki stream labels (plus
`env` and the file name) and sends the message as the log line. Session and
user ids stay inside the message: as labels they would make a stream per
visitor. A failed write is dropped; logging never breaks a request.

## Switching it on

Off by default everywhere, so nothing breaks before Loki exists: Laravel
writes nothing, the session endpoint tells the client to send nothing, and
`docker/alloy-run.sh` sleeps instead of starting Alloy. PR previews and the
yesterday app never set the switch.

1. Create the Loki app, once: `fly apps create restarters-loki`,
   `fly volumes create loki_data --app restarters-loki --region lhr --size 3`,
   then `fly deploy --config fly-loki.toml --ha=false` from a clean worktree
   (one machine, one volume).
2. In `fly.toml`, set `FEATURE__USAGE_LOGGING = "true"` and deploy
   restarters. `USAGE_LOKI_URL` already names `restarters-loki.internal:3100`.
   `GET /api/v2/session` passes the switch to the client as
   `config.usage_logging`, so one setting turns on both sides.
3. Query with `fly proxy 3100:3100 -a restarters-loki` and Loki's HTTP API,
   e.g. `{app="restarters", source="client"}`.

## Consent ✔

The cookie banner says we record pages, clicks and what is typed into fields
that other members or the public can see anyway, never passwords, email
addresses or other private details, and asks "Can we record how you use the site?" with Yes and No
buttons styled alike. In the settings dialog the same question is a pair of
radio buttons with neither chosen, and Save stays disabled until it is
answered. The answer is stored in the existing `gdprcookienotice` cookie,
which gains `v: 2`. A cookie without it came from the old banner's OK, which
switched analytics on without asking, so it counts as unanswered: no
analytics, and the banner asks again (keeping the other categories' choices).
The cookie policy describes the session id in place of the Google Analytics
cookies, which nothing sets.

Two tiers: route-level server logging for everyone; the session and user ids
on it, and every browser event, only with a yes.

The consent answer lives in the browser, so the browser is the gate: the
server takes the `X-Session-ID` header as the sign of a yes and cannot check
it further. Saying no takes effect at once in every open tab, because the
cookie is read afresh before each record, send and header.

## Mining correctness (round-2 fitness findings, all binding)

The paper simulation of the group-create flow showed naive matching fails
(route-set Jaccard ≈ 0.17 vs its own covering test). These rules are part of
the design, not optional tuning:

1. **Ambient-route denylist**: routes fired unconditionally from mounted()/
   created() hooks (an audit of the old site found e.g. `api/timezones`, `api/v2/groups/names`,
   `api/users/{id}/notifications` on the create page alone) are excluded from
   flow identity. Seeded by a one-off audit of Vue mounted() hooks;
   maintained in a checked-in list.
2. **Dual HTTP method fields**: server events record wire + effective method;
   matching uses effective (aligns with route patterns), wire retained for
   client-side reconciliation.
3. **Flow segmentation rule**: a flow ends at the first state-changing API
   response after a page_view; a navigation that is the direct redirect
   target of that response (e.g. create → /group/edit/{id}) continues the
   same flow, otherwise a new candidate begins. Auth is segmented out as its
   own sub-flow prefix (sessionStorage session ids make login a near-always
   prefix in test-driven sessions but not production ones).
4. **Variant normalization**: optional-field interactions collapse into
   field-group abstractions before variant counting; role-gated UI
   (canApprove/canNetwork etc.) is a labelled dimension, not separate flows.
5. **Known-unmatchable classes**: bare positional selectors
   (`nth-child`-only) and third-party-widget-generated classes are scored as
   unmatchable in the manifest, not silently counted against similarity.
   The Google Places autocomplete step is a documented capture blind spot
   (Google-injected DOM + custom events) — the gap report must not claim
   coverage judgement over it.

## Test-coverage manifest

- **PHPUnit**: a listener records route patterns per test. Simple stack
  inspection is NOT sufficient — 58 call sites across 23 files share the
  identical `TestCase::createGroup()` helper, including the one real
  create-group test. The disambiguation rule (first state-changing call in
  the test body of a test whose class/method name matches the route's domain
  noun, plus explicit override annotations where needed) is specified and
  unit-tested against that exact corpus before its output is trusted.
- **Playwright**: extractor reads `[data-flow]` selectors + page.goto
  targets, resolving shared helpers (utils.js) into their page/selector/route
  effects. Helper-derived evidence is weighted as SCAFFOLDING (0.25) unless a
  test title in the spec shares the flow's domain tokens — the worked example
  (docs/usage-instrumentation-worked-example.md) showed flat scoring
  mis-attributes group-create to device.test.js, which uses the same
  createGroup() helper as setup. Precondition (phase 3): audit-and-rewrite
  pass converting `page.evaluate()`-driven interactions (the existing group
  spec's submit is one) to locator-based calls; a lint flags evaluate()
  blocks containing `.click()` as unextractable.
- **Vitest**: component-name map.
- Output: `tests/coverage-manifest.json`, regenerated in CI.

## The data-flow convention (✔, with decay protection)

- Phase 3 adds `data-flow="area.step"` to the ~30–40 highest-traffic
  interactive elements (phase 1 records `data-testid`, id and component name
  meanwhile); the same attributes become the Playwright selector
  convention (zero `data-flow` exists today anywhere, including the 6 specs —
  the retrofit is a hard precondition of the round-trip gate).
- `tests/flow-registry.json` + `flowmine:lint` in CI: removing/renaming a
  registered attribute fails; malformed values fail; Playwright references
  to unregistered flows fail; new unregistered template attributes warn.
  Scans .vue templates (plain text scan).

## Round-trip validation gate (phase 3 exit criterion)

Run the 6 existing Playwright spec files (51 test blocks; each test = one
isolated session) against a locally instrumented build with capture on;
flowmine mines ONLY those events against a hand-authored, checked-in
`(spec, test title) → expected flow` ground-truth map. Pass requires:
≥90% of test-driven sessions attributed to the correct flow name, zero
cross-matches between different flows, and the create/edit ambiguity
(group.test.js deliberately straddles it) resolved by the segmentation rule.
Production mining output is not trusted until this gate passes.

## Privacy posture

- Browser capture only with an explicit yes, reactive to withdrawal.
- Server stream for everyone at route level only (no behavioural detail;
  strictly less than the nginx access logs already kept); session and user
  ids only with a yes.
- Typed text only for fields that other members or the public can see
  anyway, as listed in `client/app/utils/usageFields.json`, and only when saved
  (fields outside a form, such as filters, on each change). Never collected: passwords, email
  addresses, people's phone numbers, age or gender, invite lists and
  messages, files, query strings, URLs with ids, IP addresses, link text,
  mouse paths, scrolling, keystrokes.
- Numeric user ids only. Everything stays on our own Fly apps; nothing goes
  to a third party.
- Erasure: the raw files on the app's volume are deleted after at most 14
  days; Loki deletes after 90 days. Deleting one person's lines sooner is
  manual, with the runbook below. flowmine exports (phase 2+) are k≥5
  aggregates with no identifiers, and the LLM-facing brief contains nothing
  Sentry-joinable.
- Access: `restarters-loki` has no public address, but Loki's
  `auth_enabled` is false, so any app in the Fly organisation's private
  network, preview apps included, can read, write and delete its logs.

### Runbook: deleting one person's lines

Loki has deletion on (`deletion_mode: filter-and-delete`, compactor
retention). A request can be cancelled for an hour, then the compactor
removes the lines.

1. `fly proxy 3100:3100 -a restarters-loki`
2. For a user, by id (the `[,}]` stops 42 also matching 421):
   `curl -X POST -G http://localhost:3100/loki/api/v1/delete --data-urlencode 'query={app="restarters"} |~ "\"user_id\":42[,}]"' --data-urlencode "start=$(date -d '-91 days' +%s)"`
3. For a browser session, by id:
   `curl -X POST -G http://localhost:3100/loki/api/v1/delete --data-urlencode 'query={app="restarters"} |= "\"session_id\":\"<uuid>\""' --data-urlencode "start=$(date -d '-91 days' +%s)"`
4. Check it is listed: `curl http://localhost:3100/loki/api/v1/delete`.
5. The same lines may still be in `storage/logs/usage/` on the restarters
   machine for up to 14 days. To remove them at once, `fly ssh console -a
   restarters` and delete the matching lines from those files with `sed -i`.

Session lines carry the user id only when the person was signed in, so
deleting by user id may leave their signed-out sessions; delete those by
session id if known.

## Deployment & cost

- New infra: `restarters-loki` only (shared-cpu-1x, 512MB, one 3GB volume,
  roughly $4/month; no public address; Loki and Alpine pinned by digest;
  volume not backed up — losing it restarts collection).
- Alloy runs inside the existing restarters machine: the 1.4.2 package (the
  version Freegle runs) from Grafana's GitHub release, checked against that
  release's SHA256 checksum. It reads where it left off from `/var/log/alloy`
  on the volume, so a deploy does not resend lines.
- Loki down: Alloy keeps retrying the batch in hand (2000 tries, at most 5
  minutes apart, about a week) and stops reading the files meanwhile, so the
  backlog waits on disk and is sent when Loki is back. Lines are lost if the
  outage outlasts that, if the clean-up deletes the files first (14 days or
  1GB), or, for the one batch in hand, if Alloy restarts during the outage.
- Local dev: the files appear in `storage/logs/usage/` when
  `FEATURE__USAGE_LOGGING=true`; no Alloy or Loki needed to see them.

## Phasing (each phase its own PR)

1. **Capture** (built): the browser module and plugin, consent question,
   session id on API calls, `POST /api/v2/usage/events`, `RecordApiUsage`,
   JSON-lines writer, Alloy in the app image, the `restarters-loki` app
   config, cookie policy copy.
2. **flowmine export/mine**: Loki export → SQLite; DFG mining with
   denylist/segmentation/normalization; first usage report over ≥2 weeks of
   production data.
3. **Manifest + matching + round-trip gate**: the `data-flow` convention and
   registry with its lint, PHPUnit listener, Playwright extractor, Vitest map,
   matcher, k≥5 floor, the round-trip gate. Gate passes before any production
   gap report is issued.
4. **Golden-flow tests**: Claude consumes the gap brief; top uncovered flows
   land as reviewed tests; the loop documented as repeatable.

## Decisions taken (Edward)

| Decision | Choice |
|---|---|
| Consent model | Two-tier: route-level server logs for everyone; session/user ids and browser events only with an explicit yes (v3) |
| Client transport | Own endpoint, `POST /api/v2/usage/events` (v3; was Matomo) |
| Typed values | Decided field by field in `client/app/utils/usageFields.json`: kept for fields other members or the public can see anyway, never for passwords, email addresses or other private details; unlisted fields omitted (v3) |
| Store of record | Loki for both streams, self-hosted on Fly (v3) |
| Matomo | Retired from this design; the Nuxt client does not load it (v3) |
| Session recording | Not needed (v3) |
| Element identity | `data-testid`/id/component now; `data-flow` + registry + CI lint in phase 3 |
| flowmine language | PHP artisan |
| Grafana UI | Not initially |

## Non-goals

Session recording / DOM recording; keystroke, mouse-path or scroll capture;
values of fields not marked public in `usageFields.json`; any third-party analytics service; replacing Sentry; real-time
dashboards; instrumenting iframe stat embeds; capture on per-PR preview apps.
