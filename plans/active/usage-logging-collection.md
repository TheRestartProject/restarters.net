# Usage Logging (Collection) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record which features of Restarters are used, by how many people, so that every feature can later be shown in one table with a usage figure next to it, including the ones nobody uses.

**Architecture:** Each fact is recorded once, by whichever side sees it best. Laravel records every matched HTTP request (route pattern and controller action) in a terminating middleware. The Nuxt client records only what the server cannot see (pages viewed, clicks, links out to Talk and the wiki) and posts small batches to `POST /api/v2/usage`. Both streams are appended as JSON lines to a short-lived file on the `/var/log` volume, and Grafana Alloy in the same container sends the file to a private Loki.

**Tech stack:** Laravel 9 (PHP 8), Nuxt 4 SPA (`client/`, Vue 3, Pinia, Vitest, Playwright), Grafana Alloy, Grafana Loki, Fly.io.

**Scope:** collection only. The feature table, dashboards and any keep-or-remove analysis are a later piece of work that reads what this collects.

**Branch:** `usage-logging`, based on `nuxt-client`. Label `postnuxt`. Nothing here ships before the Nuxt cutover.

---

## 1. Background the implementer needs

### 1.1 What was asked for

From the meeting note (RESDISCO): figures on wiki usage and on event and group chat usage, so that features are either dropped or promoted. The stated ideal is "a table of all features, with a meaningful metric of usage rates, continuously (or regularly) updated".

### 1.2 What already records something, and what this plan does about it

| Existing record | What it holds | Decision |
|---|---|---|
| `audits` table (owen-it, `config/audit.php`) | Creates, updates and deletes on `User`, `Group`, `Party`, `Device`, `Alert`, `UserGroups` | Leave alone. It records what changed in the data. The usage log records that a route was called. The client adds no "saved a group" events, because the server line for the `PATCH` already says so. |
| nginx access log (`/var/log/nginx/access.log`) | Raw paths with ids, IP, user agent | Leave alone and do not ship it to Loki. The middleware line is the same request with the route pattern, the user and no IP. |
| `users.last_login_at`, `number_of_logins` | Logins | Leave alone. |
| Sentry (Laravel and browser) | Errors, broken links | Errors stay in Sentry only. The usage log has no `error` or `console` event. See section 1.5. |
| Matomo Cloud snippet | Only in the legacy Blade layout `resources/views/layouts/header_plain.blade.php` | Not ported to Nuxt. The usage log replaces it. |
| Google Analytics | Named in the cookie policy text, set by nothing | Policy text corrected in Task 11. |
| `docs/specs/manifest.json` | 256 user stories, each tied to `Controller::method` | Becomes the server half of the feature catalogue: every server line carries the same `action`, so a story with no lines is an unused feature. |
| `docs/usage-instrumentation-design.md` (July 2026) | An approved design for flow mining and test generation on the old Blade site, with Matomo carrying the client events and "no bespoke ingestion endpoint" | Its capture layer is replaced by this plan: the Blade site and its Matomo tracker are gone after Nuxt. Its decisions on consent tiers, label set, no raw IPs, no query strings and no capture on previews are kept. Task 11 marks that document accordingly. |

### 1.3 The data flow

```
Browser (Nuxt SPA, only with analytics consent and flags.usage)
  usage buffer: route, click, feature, session events
  flush every 10 s, on tab hidden and on pagehide (fetch keepalive)
        |
        v
POST /api/v2/usage  (UsageController::recordv2)        every other request
  whitelist, cap, stamp user from the token                  |
        |                                                    v
        |                                     RecordUsage middleware (terminate)
        |                                     route pattern, action, status, ms
        v                                                    |
        +------------------> UsageLogWriter <----------------+
                   /var/log/usage/usage-YYYY-MM-DD.jsonl
                   (kept 2 days, capped, never throws)
                                 |
                                 v
                    Alloy (supervisord program, same container)
                                 |
                                 v
              Loki: Fly app restarters-loki, private network only
              labels {app, env, source}; everything else in the line
```

### 1.4 Decisions

1. **API calls are logged on the server only.** The client does not log its own API calls. The two streams join on `session_id`, which the client sends as the `X-Usage-Session` header on every API call.
2. **Consent, two tiers** (kept from the July design):
   - Server request lines are written for everyone, with route-level detail only: no user, no session, no IP, no query string, no user agent string.
   - `user_id`, `role` and `session_id` are added only when the request carries `X-Usage-Session`, which the client sends only when the visitor has accepted analytics cookies (`useCookieConsent().analyticsEnabled`).
   - Client events are sent only with that same consent.
   - Withdrawing consent clears the buffer and the session id at once.
3. **Nothing typed or displayed is recorded.** Every string from the browser must match `^[A-Za-z0-9_.:\/\[\]-]{1,100}$`. An email address, a person's name or a group's name cannot pass that pattern, so the rule holds even if a later change tags an element carelessly.
4. **Route names, never paths.** `/group/view/123` is recorded as the route name `group-view-id`. Server lines record the route URI template (`api/v2/groups/{id}`).
5. **Loki labels are `app`, `env`, `source` and nothing else.** `user_id`, `session_id`, `ev`, `route` and `action` are structured metadata and fields in the line.
6. **Off by default.** `USAGE_LOG_ENABLED` is set only in `fly.toml` (production). Previews, "yesterday", local and CI record nothing, so test traffic never reaches the figures.
7. **The log can never break or slow a request.** Writes happen after the response is sent. Every failure is swallowed without a log line (a log line per failed write would be its own flood). The browser sender never throws and never goes through `$api`.
8. **Admins are recorded, and marked.** Each identified line carries `role`, so analysis can exclude staff. Automated browsers are marked (`automated`, from `navigator.webdriver`) and server lines carry a `bot` flag.
9. **Raw files live 2 days; Loki keeps 400 days**, so a feature used once a year (annual reports, year-end exports) still shows.

### 1.5 Sentry

- Errors are Sentry's. The usage log records the HTTP status of each request and nothing about exceptions.
- The usage session id is set as a Sentry tag (`usage_session`), so a Sentry event can be joined to what the person did before it. Both are behind the same analytics consent.
- The browser sender uses its own `fetch`, catches everything and reports nothing, so a blocked or failed usage post never becomes a Sentry event.
- A `beforeBreadcrumb` filter drops breadcrumbs for `/api/v2/usage`. Without it, a post every 10 seconds pushes the useful breadcrumbs out of Sentry's 100-entry trail.
- The Laravel writer uses `file_put_contents`, not a `Log` channel. A `Log` call would add a Sentry breadcrumb per line and copy every line to stderr (`LOG_CHANNEL=stderr` on Fly).
- Sentry performance tracing stays off (`traces_sample_rate` 0). It is sampled and billed per event, so it is not a substitute.

### 1.6 Problems met in Migrating Dragons and Freegle, and where this plan deals with them

| Problem seen | Evidence | Dealt with in |
|---|---|---|
| A per-user label was designed, then removed for cardinality | MD `bed13ab101` | Decision 5; Task 9 |
| 95% of sessions on a test site were Playwright, films and agents | MD `ab0a9db3a8` | Decisions 6 and 8; Task 6 (`automated`) |
| Dialog titles and messages carried people's names into the log | MD `0d29153080` | Decision 3; Task 3 (pattern), Task 7 (no text is ever read) |
| An idle tab's own log posts looked like a person using the site | MD `58f824e537`, `95d69cc66a` | Task 2 skips the usage route; Task 6 sends nothing when the buffer is empty |
| A third-party beacon was counted as the app answering | MD `6469e900b7` | Decision 1: the client logs no network calls |
| The "is logging on?" request added noise to every page load and to offline tests | MD `b7e85c8f30` | Task 4: the flag rides the existing `/api/v2/session` response |
| An environment without Loki must not break | MD `79db86bdf7` | Task 1 (writer is a no-op when off), Task 9 (Alloy idles without `USAGE_LOKI_URL`) |
| File age judged by disk clock against process clock deleted fresh files under a shifted test clock | MD `0f421575cd` | Task 1: the file name carries the date; pruning is by name, in cron, on the real clock |
| After a Loki outage, entries more than an hour older than the newest are refused | MD docs | Task 9: one file per day read in order; documented as an accepted loss |
| Inferred signals (dead clicks, hesitation) were mostly wrong | MD `3a61228a43` | Not collected. Only direct events. |
| Unused features cannot show as zero when only events are stored | MD has no catalogue; Freegle maps feature keys to route names in config | `action` on server lines keys into `docs/specs/manifest.json`; Task 8 adds a client registry with a test |
| `user_id` as a Loki label passed the stream limit and Loki silently dropped 535,859 entries in 2 days | Freegle `90b6465fed`, `8fa856503f` | Decision 5; Task 9 Step 8 checks the label list after rollout |
| Every post to the log endpoint was also logged as an API request, so each batch appeared twice | Freegle `182b304d17` | Task 2 skips `api/v2/usage` |
| The endpoint had no rate limit at first | Freegle `182b304d17`, `bdbe92cf9f` | Task 3: own limiter, keyed on the user or `Fly-Client-IP` |
| One forged line with a wrong type made Loki refuse a whole query, for good | Freegle `654e31d74f` | Task 3: events are rebuilt from a typed whitelist; nothing a browser sends is passed through |
| Lines over Loki's size limit were discarded whole, and bodies filled a disk at 1.4 GB a day | Freegle `ac5d85665b`, `e0053b29e6`, `65802e02cd` | Task 1: line cap, file cap, free-space floor; no bodies recorded; `max_line_size_truncate` in Task 9 |
| Passwords and session tokens reached Loki because bodies were truncated, not redacted | Freegle `0f56220cd9` | Bodies and query strings are never read (Task 2) |
| Click labels taken from element text, and page views carrying the full URL, can hold member content and login keys | Freegle code as it stands (no fix found) | Task 7: attributes only, route names only |
| Telemetry code threw on an unexpected browser value and broke pages | Freegle `e666d5222e`, `f673285e98` | Task 7: every listener is wrapped; Task 6: the buffer never throws |
| A log request cancelled by navigation lost a sixth of events, seven in ten on iPhone Safari | Freegle `ab91a793f9` | Task 6 and 7: `keepalive`, flush on `visibilitychange` and `pagehide` |
| Ad and tracker blockers eat the client log endpoint, so "no client events" was read as "inactive" | Freegle `f1c8f890df` | Decision 1: the server stream does not depend on the browser, and is the fallback; documented in Task 11 |
| Playwright's user agent looks like ordinary Chrome; CI sent 1,689 events a week to live Sentry | Freegle `a7425fa720` | `navigator.webdriver`, not the user agent (Task 7); off outside production (decision 6) |
| A funnel was misread (55% "abandoned") because the completing server write was not tied to the session | Freegle, 2026-07-03 analysis | Server lines carry `session_id` (Task 2, Task 5) |
| Expected 4xx responses and noisy measurements flooded Sentry until they were moved to the log as rates | Freegle `89108103ec`, `cff75eadb1` | Section 1.5: statuses are in the server line; nothing new is sent to Sentry |
| Raw Loki was too slow and too short-lived for trend questions at Freegle's volume; a nightly rollup into SQL is its durable store | Freegle plan, `0a00fa198c` | Out of scope here (collection only); see open point 5 |

Restarters-specific traps found while planning:

| Trap | Dealt with in |
|---|---|
| `VerifyUserConsentApi` answers 403 to any v2 `POST` from a user with outstanding data consents | Task 3: the route sits outside that group |
| The `api` throttle is 300 a minute per user; usage posts would eat into it | Task 3: own limiter, `api` throttle removed from the route |
| `/var/log` is a volume, so directories made in the image do not exist at run time | Task 9: `startup.sh` makes `/var/log/usage` |
| The Laravel scheduler does not run on Fly at present (branch `fix-fly-scheduler-env`) | Task 9: pruning is a plain cron line, not a scheduled command |
| `logrotate`'s `copytruncate` loses or repeats lines under a tailer | Task 1: dated files, no logrotate |
| Network sites call the API cross-origin; a new request header means a CORS preflight for guests | Task 5: accepted (`max_age` is 3600, and logged-in calls already preflight for `Authorization`); noted in the docs |
| `fetch` with `keepalive` is limited to 64 KB across all in-flight requests | Task 6: at most 50 events a batch |
| `navigator.sendBeacon` cannot send the `Authorization` header | Task 6: `fetch` with `keepalive` |
| A first page that does not exist stops later plugins from running (router fails at start) | Accepted: a visit that starts on a 404 is not recorded by the client. The server still records it. |
| `api_token` travels in query strings on legacy routes | Task 2: query strings are never read |
| Legacy callers (WordPress, Zapier, Trash Nothing) carry tokens in the path | Task 2: the URI template is recorded, not the path |

---

## 2. Record format

One JSON object per line, in the envelope Migrating Dragons already ships through Alloy (`/home/edward/migrating-dragons/ops/alloy/activity-log.alloy` is the working reference):

```json
{"ts_ns":"1764676272123456000","labels":{"app":"restarters","env":"production","source":"server"},"metadata":{"ev":"request","user_id":"12","session_id":"0b5f...","route":"api/v2/groups/{id}","action":"API\\GroupController@getGroupv2"},"line":"{...the full event as JSON...}"}
```

`line` holds every field, including the ones repeated in `metadata`, so a LogQL `| json` query needs nothing else.

### 2.1 Server event (`source: server`, `ev: request`)

| Field | Example | Notes |
|---|---|---|
| `ev` | `request` | |
| `method` | `PATCH` | Effective method (`$request->method()`) |
| `route` | `api/v2/groups/{id}` | `$request->route()->uri()` |
| `action` | `API\GroupController@updateGroupv2` | Action name with `App\Http\Controllers\` removed; `Closure` for closures |
| `status` | `200` | |
| `ms` | `84` | From `LARAVEL_START` |
| `via` | `spa`, `token`, `other` | `spa` when `X-Usage-Client` is present; `token` when a bearer token or `api_token` is present without it |
| `bot` | `false` | User agent matches the bot pattern. The user agent itself is not stored. |
| `host` | `restarters.net` | Request host, only when it is in `config('usage.hosts')`; otherwise `other` |
| `user_id`, `role`, `session_id` | `12`, `Host`, uuid | Only when `X-Usage-Session` is a valid UUID |

### 2.2 Client events (`source: client`)

Every client event has `ev`, `seq` (per page load), `page` (route name at the time), `page_id`, `session_id`, and from the server `user_id` and `role` when a valid token came with the post.

| `ev` | Extra fields | When |
|---|---|---|
| `session` | `build`, `locale`, `viewport` (`xs`/`sm`/`md`/`lg`/`xl`), `automated`, `referrer_host`, `site` | First event of each page load |
| `route` | `name`, `from` | After each navigation (`router.afterEach`) |
| `click` | `kind` + one of: `id` (`usage`), `id` (`testid`), `to` (`link`, an in-app route name), `host` (`external`) | Click on an interactive element |
| `feature` | `id` | An explicit `useUsage().feature('talk.open')` for things a click does not describe |

Not collected, on purpose: typed text, element text, scroll, focus, input events, API calls, console output, errors, hesitation or rage-click inference. The schema is a whitelist per `ev`, so adding an event later is one entry in `UsageEvents::FIELDS` and one emitter.

---

## 3. File map

**Create**

| Path | Responsibility |
|---|---|
| `config/usage.php` | Switch, directory, caps, known hosts, skipped routes |
| `app/Services/Usage/UsageLogWriter.php` | Appends envelope lines to the dated file; never throws |
| `app/Services/Usage/UsageEvents.php` | Whitelist and validation of client events |
| `app/Http/Middleware/RecordUsage.php` | One `request` event per matched request, in `terminate()` |
| `app/Http/Controllers/API/UsageController.php` | `POST /api/v2/usage` |
| `tests/Unit/Usage/UsageLogWriterTest.php`, `tests/Unit/Usage/UsageEventsTest.php` | |
| `tests/Feature/Usage/RecordUsageTest.php`, `tests/Feature/Usage/APIv2UsageTest.php` | |
| `client/app/utils/usageLog.js` | Buffer, batching, session and page ids; no Nuxt imports |
| `client/app/utils/usageClick.js` | Turns a clicked element into a `click` event, reading attributes only |
| `client/app/plugins/usage.client.ts` | Wires router, click listener, timers, consent and Sentry tag |
| `client/app/composables/useUsage.js` | `feature(id)` for components |
| `client/usage-registry.json` | Every `data-usage` and `feature()` id, with a description |
| `client/tests/utils/usageLog.spec.js`, `usageClick.spec.js`, `client/tests/plugins/usage.spec.js`, `client/tests/usageRegistry.spec.js` | |
| `client/e2e/usage.test.js` | One end-to-end check that a batch is posted |
| `docker/alloy-usage.alloy`, `docker/alloy-run.sh` | Shipper config and its supervisord wrapper |
| `.fly/loki/fly.toml`, `.fly/loki/loki.yaml`, `.fly/loki/Dockerfile` | The `restarters-loki` app |
| `docs/usage-logging.md` | Event dictionary, how to add an event, queries, erasure, operations |

**Modify**

| Path | Change |
|---|---|
| `app/Http/Kernel.php` | Add `RecordUsage` to the global `$middleware` |
| `app/Providers/RouteServiceProvider.php` | `usage` rate limiter |
| `routes/api.php` | The usage route |
| `app/Http/Controllers/API/SessionController.php` | `flags.usage` |
| `client/app/api/BaseAPI.js`, `client/app/plugins/api.ts` | Usage headers on every call |
| `client/app/utils/sentry.js` | `beforeBreadcrumb` |
| `client/app/composables/useSsoBridge.js` | `feature('talk.open')`, `feature('wiki.open')` |
| Talk and wiki touchpoint components (Task 8) | `data-usage` attributes |
| `.fly/scripts/startup.sh`, `Dockerfile.fly`, `docker/supervisord-fly.conf`, `fly.toml` | Directory, Alloy binary, program, env |
| `client/i18n/locales/client-en.json`, `client-fr.json`, `client-fr-BE.json` | Cookie policy wording |
| `docs/usage-instrumentation-design.md` | Status note |
| `docs/specs/manifest.json` | Regenerated |

---

## 4. Running tests

The Docker wrappers are awkward from a non-interactive shell. Use these forms.

```bash
# PHP (containers must be up: task docker:up-core)
script -qec "task docker:test:phpunit -- --filter=Usage -d error_reporting=8191 --no-coverage" /dev/null

# Client unit tests
cd client && npx vitest run tests/utils/usageLog.spec.js

# Client e2e
script -qec "task docker:test:playwright:client" /dev/null
```

phpunit shares its database with the local dev site and wipes it. Reseed afterwards if the dev site is needed. CI is the gate for the full suites.

---

## Task 1: Config and the file writer

**Files:**
- Create: `config/usage.php`, `app/Services/Usage/UsageLogWriter.php`
- Test: `tests/Unit/Usage/UsageLogWriterTest.php`

- [ ] **Step 1: Write the config**

```php
<?php

return [
    // Off unless the deployment turns it on. Only fly.toml (production) does.
    'enabled' => (bool) env('USAGE_LOG_ENABLED', false),

    // One file per UTC day: usage-YYYY-MM-DD.jsonl. Alloy reads them; cron deletes them after 2 days.
    'dir' => env('USAGE_LOG_DIR', storage_path('logs/usage')),

    // Loki labels. Nothing per user or per request may ever be added here.
    'app' => 'restarters',
    'env' => env('SENTRY_ENVIRONMENT', env('APP_ENV', 'local')),

    // Nothing is written once today's file reaches this size, or when the disk is this short.
    'max_file_bytes' => 200 * 1024 * 1024,
    'min_free_bytes' => 500 * 1024 * 1024,
    'max_line_bytes' => 4096,

    // Client batches.
    'max_events' => 50,
    'max_body_bytes' => 64 * 1024,
    // An event older than this when it arrives is stamped as this old.
    'max_event_age_ms' => 5 * 60 * 1000,

    // Request hosts recorded by name; any other host is recorded as "other".
    'hosts' => array_filter(explode(',', env('USAGE_LOG_HOSTS', 'restarters.net'))),

    // Route URIs the middleware does not record.
    'skip_routes' => ['api/v2/usage'],

    'bot_pattern' => '/bot|crawl|spider|slurp|curl|wget|python|java\/|go-http|monitor|uptime|headless|lighthouse|facebookexternalhit|preview/i',
];
```

- [ ] **Step 2: Write the failing tests**

```php
<?php

namespace Tests\Unit\Usage;

use App\Services\Usage\UsageLogWriter;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\File;
use Tests\TestCase;

class UsageLogWriterTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir().'/usage-test-'.uniqid();
        config(['usage.enabled' => true, 'usage.dir' => $this->dir, 'usage.env' => 'testing']);
    }

    protected function tearDown(): void
    {
        File::deleteDirectory($this->dir);
        parent::tearDown();
    }

    private function lines(): array
    {
        $files = glob($this->dir.'/usage-*.jsonl');

        return $files ? array_map('json_decode', file($files[0], FILE_IGNORE_NEW_LINES)) : [];
    }

    public function testWritesOneEnvelopeLinePerEvent(): void
    {
        $at = CarbonImmutable::parse('2026-12-02T10:11:12.123456Z');

        $written = app(UsageLogWriter::class)->write('server', [
            ['at' => $at, 'event' => ['ev' => 'request', 'route' => 'api/v2/groups/{id}', 'user_id' => 12]],
        ]);

        $this->assertSame(1, $written);
        $this->assertFileExists($this->dir.'/usage-2026-12-02.jsonl');

        $line = $this->lines()[0];
        $this->assertSame('1764670272123456000', $line->ts_ns);
        $this->assertEquals(['app' => 'restarters', 'env' => 'testing', 'source' => 'server'], (array) $line->labels);
        $this->assertSame('request', $line->metadata->ev);
        $this->assertSame('12', $line->metadata->user_id);
        $this->assertSame('api/v2/groups/{id}', $line->metadata->route);
        $this->assertSame('api/v2/groups/{id}', json_decode($line->line)->route);
    }

    public function testMetadataLeavesOutAbsentFields(): void
    {
        app(UsageLogWriter::class)->write('server', [
            ['at' => CarbonImmutable::now(), 'event' => ['ev' => 'request', 'route' => 'x']],
        ]);

        $this->assertObjectNotHasProperty('user_id', $this->lines()[0]->metadata);
        $this->assertObjectNotHasProperty('session_id', $this->lines()[0]->metadata);
    }

    public function testWritesNothingWhenDisabled(): void
    {
        config(['usage.enabled' => false]);

        $this->assertSame(0, app(UsageLogWriter::class)->write('server', [
            ['at' => CarbonImmutable::now(), 'event' => ['ev' => 'request']],
        ]));
        $this->assertDirectoryDoesNotExist($this->dir);
    }

    public function testNeverThrowsWhenTheDirectoryCannotBeWritten(): void
    {
        config(['usage.dir' => '/proc/nope/usage']);

        $this->assertSame(0, app(UsageLogWriter::class)->write('server', [
            ['at' => CarbonImmutable::now(), 'event' => ['ev' => 'request']],
        ]));
    }

    public function testStopsAtTheFileSizeCap(): void
    {
        config(['usage.max_file_bytes' => 10]);
        $writer = app(UsageLogWriter::class);
        $entry = [['at' => CarbonImmutable::now(), 'event' => ['ev' => 'request']]];

        $this->assertSame(1, $writer->write('server', $entry));
        $this->assertSame(0, $writer->write('server', $entry));
    }

    public function testSkipsAnEventWhoseLineIsTooLong(): void
    {
        config(['usage.max_line_bytes' => 200]);

        $this->assertSame(0, app(UsageLogWriter::class)->write('client', [
            ['at' => CarbonImmutable::now(), 'event' => ['ev' => 'click', 'id' => str_repeat('a', 500)]],
        ]));
    }
}
```

`assertObjectNotHasProperty` needs PHPUnit 10.1. If this branch is still on PHPUnit 9, use `assertFalse(property_exists(...))`. Check `composer.json` first.

- [ ] **Step 3: Run them and see them fail**

Run: `script -qec "task docker:test:phpunit -- --filter=UsageLogWriterTest -d error_reporting=8191 --no-coverage" /dev/null`
Expected: errors, `Class "App\Services\Usage\UsageLogWriter" not found`.

- [ ] **Step 4: Write the writer**

```php
<?php

namespace App\Services\Usage;

use Carbon\CarbonInterface;

/**
 * Appends usage events to today's file, for Alloy to send to Loki.
 *
 * Nothing here may throw, log or slow a request: a failed write is dropped in silence. It uses
 * file_put_contents and not a Log channel on purpose - a Log call would add a Sentry breadcrumb
 * for every line and copy every line to stderr.
 */
class UsageLogWriter
{
    // Copied into Loki's structured metadata as well as the line, so they can be filtered without parsing.
    private const METADATA = ['ev', 'user_id', 'session_id', 'route', 'action'];

    /**
     * @param  string  $source  "server" or "client"
     * @param  array<int, array{at: CarbonInterface, event: array}>  $entries
     * @return int how many lines were written
     */
    public function write(string $source, array $entries): int
    {
        if (! config('usage.enabled') || ! $entries) {
            return 0;
        }

        try {
            return $this->append($source, $entries);
        } catch (\Throwable $e) {
            return 0;
        }
    }

    private function append(string $source, array $entries): int
    {
        $dir = config('usage.dir');

        if (! is_dir($dir) && ! @mkdir($dir, 0750, true) && ! is_dir($dir)) {
            return 0;
        }

        $free = @disk_free_space($dir);
        if ($free !== false && $free < config('usage.min_free_bytes')) {
            return 0;
        }

        // Grouped by the day of each event, so an event stamped just before midnight goes in that day's file.
        $byFile = [];
        $labels = ['app' => config('usage.app'), 'env' => config('usage.env'), 'source' => $source];

        foreach ($entries as $entry) {
            $at = $entry['at']->utc();
            $event = $entry['event'];

            $metadata = [];
            foreach (self::METADATA as $key) {
                if (isset($event[$key]) && $event[$key] !== '') {
                    $metadata[$key] = (string) $event[$key];
                }
            }

            $line = json_encode([
                'ts_ns' => $at->format('U').$at->format('u').'000',
                'labels' => $labels,
                'metadata' => (object) $metadata,
                'line' => json_encode($event, JSON_UNESCAPED_SLASHES),
            ], JSON_UNESCAPED_SLASHES);

            if ($line === false || strlen($line) > config('usage.max_line_bytes')) {
                continue;
            }

            $byFile[$dir.'/usage-'.$at->format('Y-m-d').'.jsonl'][] = $line;
        }

        $written = 0;

        foreach ($byFile as $file => $lines) {
            clearstatcache(true, $file);
            if (is_file($file) && filesize($file) >= config('usage.max_file_bytes')) {
                continue;
            }

            // One write call per batch under a lock, so lines from php-fpm workers never interleave.
            if (@file_put_contents($file, implode("\n", $lines)."\n", FILE_APPEND | LOCK_EX) !== false) {
                $written += count($lines);
            }
        }

        return $written;
    }
}
```

- [ ] **Step 5: Run the tests and see them pass**

Run the command from Step 3. Expected: `OK (6 tests`.

- [ ] **Step 6: Commit**

```bash
git add config/usage.php app/Services/Usage/UsageLogWriter.php tests/Unit/Usage/UsageLogWriterTest.php
git commit -m "Usage log: config and file writer"
```

---

## Task 2: Server request events

**Files:**
- Create: `app/Http/Middleware/RecordUsage.php`
- Modify: `app/Http/Kernel.php` (global `$middleware`, after `HandleCors`)
- Test: `tests/Feature/Usage/RecordUsageTest.php`

- [ ] **Step 1: Write the failing tests**

```php
<?php

namespace Tests\Feature\Usage;

use App\Role;
use App\User;
use Illuminate\Support\Facades\File;
use Tests\TestCase;

class RecordUsageTest extends TestCase
{
    private string $dir;

    private const SESSION = '0b5f7a52-7f0e-4c56-9d7e-1c2b3a4d5e6f';

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir().'/usage-test-'.uniqid();
        config(['usage.enabled' => true, 'usage.dir' => $this->dir, 'usage.hosts' => ['localhost']]);
    }

    protected function tearDown(): void
    {
        File::deleteDirectory($this->dir);
        parent::tearDown();
    }

    private function events(): array
    {
        $out = [];
        foreach (glob($this->dir.'/usage-*.jsonl') ?: [] as $file) {
            foreach (file($file, FILE_IGNORE_NEW_LINES) as $line) {
                $out[] = json_decode(json_decode($line)->line, true);
            }
        }

        return $out;
    }

    public function testRecordsTheRoutePatternAndActionNotThePath(): void
    {
        $this->get('/api/v2/session?api_token=secret&locale=fr')->assertOk();

        $events = $this->events();
        $this->assertCount(1, $events);
        $this->assertSame('request', $events[0]['ev']);
        $this->assertSame('GET', $events[0]['method']);
        $this->assertSame('api/v2/session', $events[0]['route']);
        $this->assertSame('API\SessionController@getSessionv2', $events[0]['action']);
        $this->assertSame(200, $events[0]['status']);
        $this->assertIsInt($events[0]['ms']);
        $this->assertSame('localhost', $events[0]['host']);
        $this->assertStringNotContainsString('secret', json_encode($events));
        $this->assertStringNotContainsString('locale', json_encode($events));
    }

    public function testLeavesOutTheUserWithoutTheSessionHeader(): void
    {
        $user = User::factory()->create(['role' => Role::RESTARTER]);

        $this->actingAs($user, 'sanctum')->get('/api/v2/session')->assertOk();

        $this->assertArrayNotHasKey('user_id', $this->events()[0]);
        $this->assertArrayNotHasKey('session_id', $this->events()[0]);
    }

    public function testAddsUserRoleAndSessionWithTheSessionHeader(): void
    {
        $user = User::factory()->create(['role' => Role::RESTARTER]);

        $this->actingAs($user, 'sanctum')
            ->withHeaders(['X-Usage-Session' => self::SESSION, 'X-Usage-Client' => 'nuxt'])
            ->get('/api/v2/session')->assertOk();

        $event = $this->events()[0];
        $this->assertSame($user->id, $event['user_id']);
        $this->assertSame('Restarter', $event['role']);
        $this->assertSame(self::SESSION, $event['session_id']);
        $this->assertSame('spa', $event['via']);
    }

    public function testIgnoresASessionHeaderThatIsNotAUuid(): void
    {
        $this->withHeaders(['X-Usage-Session' => 'jane@example.com'])->get('/api/v2/session')->assertOk();

        $this->assertArrayNotHasKey('session_id', $this->events()[0]);
        $this->assertStringNotContainsString('jane', json_encode($this->events()));
    }

    public function testMarksBots(): void
    {
        $this->withHeaders(['User-Agent' => 'Mozilla/5.0 (compatible; Googlebot/2.1)'])->get('/api/v2/session');

        $this->assertTrue($this->events()[0]['bot']);
        $this->assertStringNotContainsString('Googlebot', json_encode($this->events()));
    }

    public function testDoesNotRecordUnmatchedRoutes(): void
    {
        $this->get('/api/v2/no-such-thing/.env')->assertNotFound();

        $this->assertSame([], $this->events());
    }

    public function testDoesNotRecordTheUsageEndpointItself(): void
    {
        $this->postJson('/api/v2/usage', []);

        $this->assertSame([], array_filter($this->events(), fn ($e) => $e['ev'] === 'request'));
    }

    public function testRecordsNothingWhenDisabled(): void
    {
        config(['usage.enabled' => false]);

        $this->get('/api/v2/session')->assertOk();

        $this->assertSame([], $this->events());
    }
}
```

Check two names before running: the role constant (`Role::RESTARTER`) and the role's display name (`'Restarter'`) in `app/Role.php` and `User::getRoleName()` or its equivalent. `SessionController::userPayload()` shows how `role_name` is produced; the middleware must produce the same string.

- [ ] **Step 2: Run them and see them fail**

Run: `script -qec "task docker:test:phpunit -- --filter=RecordUsageTest -d error_reporting=8191 --no-coverage" /dev/null`
Expected: failures, no usage files written.

- [ ] **Step 3: Write the middleware**

```php
<?php

namespace App\Http\Middleware;

use App\Services\Usage\UsageLogWriter;
use Carbon\CarbonImmutable;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

/**
 * Writes one usage event for every request that matched a route: which feature was called, not
 * what was sent. Runs in terminate(), after the response has gone.
 *
 * Never read here: the path (it holds ids and, on legacy routes, tokens), the query string
 * (api_token), the body, the IP address. The user agent is read only to set the bot flag.
 *
 * The user and session are recorded only when the browser sent X-Usage-Session, which the
 * client does only for a visitor who accepted analytics cookies.
 */
class RecordUsage
{
    public function __construct(private UsageLogWriter $writer)
    {
    }

    public function handle(Request $request, Closure $next): Response
    {
        return $next($request);
    }

    public function terminate(Request $request, Response $response): void
    {
        if (! config('usage.enabled')) {
            return;
        }

        try {
            $event = $this->event($request, $response);
        } catch (\Throwable $e) {
            return;
        }

        if ($event) {
            $this->writer->write('server', [['at' => CarbonImmutable::now(), 'event' => $event]]);
        }
    }

    private function event(Request $request, Response $response): ?array
    {
        $route = $request->route();

        // No route: a scanner or a broken link. Sentry's broken-link report covers the ones that matter.
        if (! $route || $request->isMethod('OPTIONS')) {
            return null;
        }

        $uri = $route->uri();

        if (in_array($uri, config('usage.skip_routes'), true)) {
            return null;
        }

        $host = $request->getHost();
        $spa = $request->hasHeader('X-Usage-Client');
        $token = $request->bearerToken() || $request->query->has('api_token');

        $event = [
            'ev' => 'request',
            'method' => $request->method(),
            'route' => $uri,
            'action' => Str::after($route->getActionName(), 'App\\Http\\Controllers\\'),
            'status' => $response->getStatusCode(),
            'ms' => defined('LARAVEL_START') ? (int) round((microtime(true) - LARAVEL_START) * 1000) : 0,
            'via' => $spa ? 'spa' : ($token ? 'token' : 'other'),
            'bot' => (bool) preg_match(config('usage.bot_pattern'), (string) $request->userAgent()),
            'host' => in_array($host, config('usage.hosts'), true) ? $host : 'other',
        ];

        $session = (string) $request->header('X-Usage-Session');

        if (Str::isUuid($session)) {
            $event['session_id'] = $session;

            $user = $request->user('sanctum') ?? $request->user('api');
            if ($user) {
                $event['user_id'] = $user->id;
                $event['role'] = $user->getRoleName();
            }
        }

        return $event;
    }
}
```

Replace `$user->getRoleName()` with whatever `SessionController::userPayload()` uses for `role_name`.

- [ ] **Step 4: Register it**

In `app/Http/Kernel.php`, add to the global `$middleware` array after `HandleCors`:

```php
        \App\Http\Middleware\RecordUsage::class,
```

- [ ] **Step 5: Run the tests**

Expected: all pass except `testDoesNotRecordTheUsageEndpointItself`, which passes trivially now (the route does not exist) and becomes meaningful after Task 3.

- [ ] **Step 6: Run the two route-surface tests, since a global middleware touches every route**

Run: `script -qec "task docker:test:phpunit -- --filter=ApiOnlyRouteSurfaceTest -d error_reporting=8191 --no-coverage" /dev/null`
Expected: pass.

- [ ] **Step 7: Commit**

```bash
git add app/Http/Middleware/RecordUsage.php app/Http/Kernel.php tests/Feature/Usage/RecordUsageTest.php
git commit -m "Usage log: one event per matched request"
```

---

## Task 3: The endpoint for client events

**Files:**
- Create: `app/Services/Usage/UsageEvents.php`, `app/Http/Controllers/API/UsageController.php`
- Modify: `routes/api.php`, `app/Providers/RouteServiceProvider.php`
- Test: `tests/Unit/Usage/UsageEventsTest.php`, `tests/Feature/Usage/APIv2UsageTest.php`

- [ ] **Step 1: Write the failing unit tests for the whitelist**

```php
<?php

namespace Tests\Unit\Usage;

use App\Services\Usage\UsageEvents;
use PHPUnit\Framework\TestCase;

class UsageEventsTest extends TestCase
{
    public function testKeepsOnlyTheFieldsOfTheEventType(): void
    {
        $clean = UsageEvents::clean(['ev' => 'route', 'seq' => 3, 'at' => 1764670272000, 'page' => 'group-view-id',
            'name' => 'group-view-id', 'from' => 'dashboard', 'path' => '/group/view/12', 'title' => 'Hackney Fixers']);

        $this->assertSame(['ev' => 'route', 'seq' => 3, 'page' => 'group-view-id', 'name' => 'group-view-id', 'from' => 'dashboard'], $clean);
    }

    public function testRejectsUnknownEventTypes(): void
    {
        $this->assertNull(UsageEvents::clean(['ev' => 'keypress', 'seq' => 1, 'at' => 1]));
    }

    /** @dataProvider personalStrings */
    public function testDropsStringsThatCouldBePersonal(string $value): void
    {
        $clean = UsageEvents::clean(['ev' => 'click', 'seq' => 1, 'at' => 1, 'kind' => 'usage', 'id' => $value]);

        $this->assertArrayNotHasKey('id', $clean);
    }

    public static function personalStrings(): array
    {
        return [
            'email' => ['jane@example.com'],
            'name' => ['Jane Bloggs'],
            'accented name' => ['Zoé'],
            'too long' => [str_repeat('a', 101)],
            'empty' => [''],
            'query string' => ['group?token=abc'],
        ];
    }

    public function testKeepsIdsRouteNamesAndHosts(): void
    {
        foreach (['talk.open', 'group-view-id', 'party-create-group_id', 'nav-talk', 'talk.restarters.net', 'networks-id'] as $value) {
            $clean = UsageEvents::clean(['ev' => 'click', 'seq' => 1, 'at' => 1, 'kind' => 'usage', 'id' => $value]);
            $this->assertSame($value, $clean['id']);
        }
    }

    public function testClickKindMustBeKnown(): void
    {
        $this->assertNull(UsageEvents::clean(['ev' => 'click', 'seq' => 1, 'at' => 1, 'kind' => 'hover']));
    }

    public function testSessionEventTypes(): void
    {
        $clean = UsageEvents::clean(['ev' => 'session', 'seq' => 0, 'at' => 1, 'build' => 'ed0aec2', 'locale' => 'fr-BE',
            'viewport' => 'md', 'automated' => true, 'referrer_host' => 'www.google.com', 'site' => 'repairtogether']);

        $this->assertTrue($clean['automated']);
        $this->assertSame('md', $clean['viewport']);
    }
}
```

- [ ] **Step 2: Run and see them fail**

Run: `script -qec "task docker:test:phpunit -- --filter=UsageEventsTest -d error_reporting=8191 --no-coverage" /dev/null`
Expected: `Class "App\Services\Usage\UsageEvents" not found`.

- [ ] **Step 3: Write the whitelist**

```php
<?php

namespace App\Services\Usage;

/**
 * What a browser may put in the usage log. An event is rebuilt from this list, never passed through.
 *
 * Every string must match SAFE. An email address, a person's name or a group's name cannot
 * (no "@", no spaces, no letters outside ASCII), so nothing typed or displayed can be recorded
 * even when a component is tagged carelessly.
 */
class UsageEvents
{
    public const SAFE = '/^[A-Za-z0-9_.:\/\[\]-]{1,100}$/';

    private const VIEWPORTS = ['xs', 'sm', 'md', 'lg', 'xl'];
    private const CLICK_KINDS = ['usage', 'testid', 'link', 'external'];

    // Per event type: field => 'safe' | 'bool' | list of allowed values.
    public const FIELDS = [
        'session' => ['build' => 'safe', 'locale' => 'safe', 'viewport' => self::VIEWPORTS, 'automated' => 'bool',
            'referrer_host' => 'safe', 'site' => 'safe'],
        'route' => ['name' => 'safe', 'from' => 'safe'],
        'click' => ['kind' => self::CLICK_KINDS, 'id' => 'safe', 'to' => 'safe', 'host' => 'safe'],
        'feature' => ['id' => 'safe'],
    ];

    // Fields a type cannot do without.
    private const REQUIRED = ['route' => ['name'], 'click' => ['kind'], 'feature' => ['id']];

    public static function clean(mixed $raw): ?array
    {
        if (! is_array($raw) || ! is_string($raw['ev'] ?? null) || ! isset(self::FIELDS[$raw['ev']])) {
            return null;
        }

        if (! is_int($raw['seq'] ?? null) || $raw['seq'] < 0 || $raw['seq'] > 1000000) {
            return null;
        }

        $clean = ['ev' => $raw['ev'], 'seq' => $raw['seq']];

        if (self::safe($raw['page'] ?? null)) {
            $clean['page'] = $raw['page'];
        }

        foreach (self::FIELDS[$raw['ev']] as $field => $rule) {
            $value = $raw[$field] ?? null;

            if ($rule === 'safe' && self::safe($value)) {
                $clean[$field] = $value;
            } elseif ($rule === 'bool' && is_bool($value)) {
                $clean[$field] = $value;
            } elseif (is_array($rule) && in_array($value, $rule, true)) {
                $clean[$field] = $value;
            }
        }

        foreach (self::REQUIRED[$raw['ev']] ?? [] as $field) {
            if (! isset($clean[$field])) {
                return null;
            }
        }

        return $clean;
    }

    public static function safe(mixed $value): bool
    {
        return is_string($value) && preg_match(self::SAFE, $value) === 1;
    }
}
```

- [ ] **Step 4: Run the unit tests and see them pass**

Expected: `OK`.

- [ ] **Step 5: Write the failing feature tests**

```php
<?php

namespace Tests\Feature\Usage;

use App\Role;
use App\User;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\File;
use Tests\TestCase;

/**
 * @story:UsageController::recordv2
 */
class APIv2UsageTest extends TestCase
{
    private string $dir;

    private const SESSION = '0b5f7a52-7f0e-4c56-9d7e-1c2b3a4d5e6f';
    private const PAGE = '9c1d2e3f-0a1b-4c2d-8e3f-4a5b6c7d8e9f';

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir().'/usage-test-'.uniqid();
        config(['usage.enabled' => true, 'usage.dir' => $this->dir]);
        CarbonImmutable::setTestNow('2026-12-02T10:00:00Z');
    }

    protected function tearDown(): void
    {
        CarbonImmutable::setTestNow();
        File::deleteDirectory($this->dir);
        parent::tearDown();
    }

    private function batch(array $events, array $over = []): array
    {
        return array_merge(['session' => self::SESSION, 'page' => self::PAGE, 'sent_at' => 1764669600000, 'events' => $events], $over);
    }

    private function lines(): array
    {
        $out = [];
        foreach (glob($this->dir.'/usage-*.jsonl') ?: [] as $file) {
            foreach (file($file, FILE_IGNORE_NEW_LINES) as $line) {
                $out[] = json_decode($line, true);
            }
        }

        return $out;
    }

    public function testAcceptsABatchFromAGuest(): void
    {
        $this->postJson('/api/v2/usage', $this->batch([
            ['ev' => 'route', 'seq' => 1, 'at' => 1764669598000, 'page' => 'group-all', 'name' => 'group-all'],
            ['ev' => 'click', 'seq' => 2, 'at' => 1764669599000, 'page' => 'group-all', 'kind' => 'testid', 'id' => 'nav-talk'],
        ]))->assertStatus(202)->assertJson(['accepted' => 2]);

        $lines = $this->lines();
        $this->assertCount(2, $lines);
        $this->assertSame('client', $lines[0]['labels']['source']);

        $event = json_decode($lines[0]['line'], true);
        $this->assertSame(self::SESSION, $event['session_id']);
        $this->assertSame(self::PAGE, $event['page_id']);
        $this->assertArrayNotHasKey('user_id', $event);
    }

    public function testStampsTheUserFromTheTokenNeverFromTheBody(): void
    {
        $user = User::factory()->create(['role' => Role::RESTARTER]);

        $this->actingAs($user, 'sanctum')->postJson('/api/v2/usage', $this->batch(
            [['ev' => 'feature', 'seq' => 1, 'at' => 1764669599000, 'id' => 'talk.open', 'user_id' => 999]],
            ['user_id' => 999],
        ))->assertStatus(202);

        $event = json_decode($this->lines()[0]['line'], true);
        $this->assertSame($user->id, $event['user_id']);
        $this->assertSame('Restarter', $event['role']);
    }

    public function testTimesEventsByHowLongAgoTheBrowserSaysTheyHappened(): void
    {
        // The browser's clock is an hour fast. Only the gap between sent_at and at is trusted.
        $this->postJson('/api/v2/usage', $this->batch(
            [['ev' => 'feature', 'seq' => 1, 'at' => 1764673200000 - 4000, 'id' => 'talk.open']],
            ['sent_at' => 1764673200000],
        ))->assertStatus(202);

        $expected = CarbonImmutable::parse('2026-12-02T09:59:56Z');
        $this->assertSame($expected->format('U').'000000000', $this->lines()[0]['ts_ns']);
    }

    public function testAnEventClaimingToBeVeryOldIsStampedAtTheAgeLimit(): void
    {
        $this->postJson('/api/v2/usage', $this->batch(
            [['ev' => 'feature', 'seq' => 1, 'at' => 1, 'id' => 'talk.open']],
        ))->assertStatus(202);

        $expected = CarbonImmutable::parse('2026-12-02T09:55:00Z');
        $this->assertSame($expected->format('U').'000000000', $this->lines()[0]['ts_ns']);
    }

    public function testDropsEventsThatFailTheWhitelistAndKeepsTheRest(): void
    {
        $this->postJson('/api/v2/usage', $this->batch([
            ['ev' => 'keypress', 'seq' => 1, 'at' => 1764669599000],
            ['ev' => 'feature', 'seq' => 2, 'at' => 1764669599000, 'id' => 'talk.open'],
        ]))->assertStatus(202)->assertJson(['accepted' => 1]);
    }

    public function testRejectsABatchWithoutAValidSession(): void
    {
        $this->postJson('/api/v2/usage', $this->batch([], ['session' => 'jane@example.com']))->assertStatus(422);
        $this->assertSame([], $this->lines());
    }

    public function testRejectsTooManyEvents(): void
    {
        $events = array_fill(0, 51, ['ev' => 'feature', 'seq' => 1, 'at' => 1764669599000, 'id' => 'talk.open']);

        $this->postJson('/api/v2/usage', $this->batch($events))->assertStatus(422);
    }

    public function testAcceptsAndDropsWhenDisabled(): void
    {
        config(['usage.enabled' => false]);

        $this->postJson('/api/v2/usage', $this->batch([
            ['ev' => 'feature', 'seq' => 1, 'at' => 1764669599000, 'id' => 'talk.open'],
        ]))->assertStatus(202)->assertJson(['accepted' => 0]);
    }

    public function testAUserWithOutstandingConsentsIsNotRefused(): void
    {
        // VerifyUserConsentApi answers 403 to v2 POSTs from such users; this route is outside it.
        $user = User::factory()->create(['role' => Role::RESTARTER, 'consent_gdpr' => null, 'consent_future_data' => null]);

        $this->actingAs($user, 'sanctum')->postJson('/api/v2/usage', $this->batch([
            ['ev' => 'feature', 'seq' => 1, 'at' => 1764669599000, 'id' => 'talk.open'],
        ]))->assertStatus(202);
    }

    public function testHasItsOwnRateLimit(): void
    {
        for ($i = 0; $i < 30; $i++) {
            $this->postJson('/api/v2/usage', $this->batch([]))->assertStatus(202);
        }

        $this->postJson('/api/v2/usage', $this->batch([]))->assertStatus(429);
    }
}
```

Check the consent column names against `User::hasUserGivenConsent()` before running.

- [ ] **Step 6: Run and see them fail**

Run: `script -qec "task docker:test:phpunit -- --filter=APIv2UsageTest -d error_reporting=8191 --no-coverage" /dev/null`
Expected: 404s.

- [ ] **Step 7: Write the controller**

```php
<?php

namespace App\Http\Controllers\API;

use App\Attributes\Feature;
use App\Attributes\NoStory;
use App\Http\Controllers\Controller;
use App\Services\Usage\UsageEvents;
use App\Services\Usage\UsageLogWriter;
use Carbon\CarbonImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

#[Feature('Platform', description: 'Platform-wide statistics and public impact data')]
class UsageController extends Controller
{
    /**
     * @OA\Post(
     *      path="/api/v2/usage",
     *      operationId="recordUsagev2",
     *      tags={"Usage"},
     *      summary="Record a batch of feature-usage events from the web client",
     *      description="Sent by the Nuxt client for visitors who accepted analytics cookies. Events are rebuilt from a whitelist: route names, element ids and hosts only, never anything typed or displayed. The user is taken from the bearer token when there is one, never from the body. Always answers 202, including when recording is switched off.",
     *      @OA\RequestBody(required=true, @OA\JsonContent(
     *          required={"session","page","sent_at","events"},
     *          @OA\Property(property="session", type="string", format="uuid"),
     *          @OA\Property(property="page", type="string", format="uuid"),
     *          @OA\Property(property="sent_at", type="integer", description="Browser clock, ms"),
     *          @OA\Property(property="events", type="array", maxItems=50, @OA\Items(type="object",
     *              @OA\Property(property="ev", type="string", enum={"session","route","click","feature"}),
     *              @OA\Property(property="seq", type="integer"),
     *              @OA\Property(property="at", type="integer", description="Browser clock, ms"),
     *              @OA\Property(property="page", type="string", description="Route name")
     *          ))
     *      )),
     *      @OA\Response(response=202, description="Taken", @OA\JsonContent(@OA\Property(property="accepted", type="integer"))),
     *      @OA\Response(response=413, description="Body over 64 KB"),
     *      @OA\Response(response=422, ref="#/components/responses/ValidationError"),
     *      @OA\Response(response=429, description="Too many batches")
     * )
     */
    #[NoStory(reason: 'Collects feature-usage events from the client; not a feature a user sees')]
    public function recordv2(Request $request, UsageLogWriter $writer): JsonResponse
    {
        if (strlen($request->getContent()) > config('usage.max_body_bytes')) {
            return response()->json(['message' => 'Too large'], 413);
        }

        $request->validate([
            'session' => 'required|uuid',
            'page' => 'required|uuid',
            'sent_at' => 'required|integer',
            'events' => 'present|array|max:'.config('usage.max_events'),
        ]);

        if (! config('usage.enabled')) {
            return response()->json(['accepted' => 0], 202);
        }

        $user = $request->user('sanctum');
        $now = CarbonImmutable::now();
        $sentAt = (int) $request->input('sent_at');
        $entries = [];

        foreach ($request->input('events') as $raw) {
            $event = UsageEvents::clean($raw);

            if (! $event) {
                continue;
            }

            $event['session_id'] = $request->input('session');
            $event['page_id'] = $request->input('page');

            if ($user) {
                $event['user_id'] = $user->id;
                $event['role'] = $user->getRoleName();
            }

            // The browser's clock is not trusted, only how long before sending it says the event happened.
            $age = is_int($raw['at'] ?? null) ? $sentAt - $raw['at'] : 0;
            $age = max(0, min($age, config('usage.max_event_age_ms')));

            $entries[] = ['at' => $now->subMilliseconds($age), 'event' => $event];
        }

        return response()->json(['accepted' => $writer->write('client', $entries)], 202);
    }
}
```

Use the same role-name call as in Task 2. If a `Usage` OpenAPI tag needs declaring (see how `Session` is declared, likely in `app/Http/Controllers/Controller.php` or an `OpenApi` file), add it.

- [ ] **Step 8: Add the limiter**

In `app/Providers/RouteServiceProvider.php`, beside the `auth` limiter:

```php
        // The web client's usage batches: one every 10 seconds per open tab. Separate from 'api' so that
        // they never use up a person's API allowance.
        RateLimiter::for('usage', function (Request $request) {
            $user = $request->user('sanctum');

            return Limit::perMinute(30)->by($user
                ? 'usage-user:'.$user->id
                : 'usage-ip:'.($request->header('Fly-Client-IP') ?: $request->ip()));
        });
```

- [ ] **Step 9: Add the route**

In `routes/api.php`, immediately before the `Route::prefix('v2')->middleware(VerifyUserConsentApi::class)` group:

```php
// Feature-usage events from the web client (docs/usage-logging.md).  Outside the v2 group on purpose:
// VerifyUserConsentApi would answer 403 to this POST for a user with outstanding data consents, and
// it has its own rate limit so that it never counts against the 'api' one.
Route::post('/v2/usage', [API\UsageController::class, 'recordv2'])
    ->withoutMiddleware(\Illuminate\Routing\Middleware\ThrottleRequests::class.':api')
    ->middleware('throttle:usage');
```

- [ ] **Step 10: Run the Usage tests**

Run: `script -qec "task docker:test:phpunit -- --filter=Usage -d error_reporting=8191 --no-coverage" /dev/null`
Expected: all pass, including `RecordUsageTest::testDoesNotRecordTheUsageEndpointItself`.

If `testHasItsOwnRateLimit` gets 429 before the 31st call or never, `withoutMiddleware` did not match the group's middleware string. Print `Route::getRoutes()->getByAction(...)->gatherMiddleware()` in tinker to see the exact string the `api` group uses.

- [ ] **Step 11: Regenerate the specs manifest and commit**

`specs:extract` produces long output that hangs the task wrapper. Write the command to a file under `storage/` and run that:

```bash
printf '#!/bin/sh\nphp artisan specs:extract > storage/specs-extract.out 2>&1\necho done\n' > storage/specs-extract.sh
script -qec "task docker:run:bash -- sh storage/specs-extract.sh" /dev/null
rm storage/specs-extract.sh storage/specs-extract.out
git add app/Services/Usage/UsageEvents.php app/Http/Controllers/API/UsageController.php routes/api.php \
  app/Providers/RouteServiceProvider.php tests/Unit/Usage/UsageEventsTest.php tests/Feature/Usage/APIv2UsageTest.php \
  docs/specs/manifest.json
git commit -m "Usage log: endpoint for client events"
```

---

## Task 4: Tell the client whether recording is on

**Files:**
- Modify: `app/Http/Controllers/API/SessionController.php` (the `flags` array near line 164, and its `@OA\Property(property="flags"` block near line 66)
- Test: the existing session test file (find it with `grep -rl getSessionv2 tests/`)

- [ ] **Step 1: Add a failing test** to the existing session feature test class:

```php
    public function testSessionSaysWhetherUsageRecordingIsOn(): void
    {
        config(['usage.enabled' => false]);
        $this->getJson('/api/v2/session')->assertJsonPath('data.flags.usage', false);

        config(['usage.enabled' => true]);
        $this->getJson('/api/v2/session')->assertJsonPath('data.flags.usage', true);
    }
```

- [ ] **Step 2: Run it and see it fail** (`--filter=testSessionSaysWhetherUsageRecordingIsOn`). Expected: path `data.flags.usage` missing.

- [ ] **Step 3: Add the flag.** In the `'flags' => [` array:

```php
                // Whether the client should record feature usage (docs/usage-logging.md).
                'usage' => (bool) config('usage.enabled'),
```

and in the annotation, after the `onboarding` property:

```php
     *                      @OA\Property(property="usage", type="boolean", description="Whether the client records feature usage")
```

- [ ] **Step 4: Run the test and see it pass. Commit.**

```bash
git add app/Http/Controllers/API/SessionController.php tests/
git commit -m "Usage log: session flag tells the client whether to record"
```

There is deliberately no separate "config" request: the flag rides a response the client already fetches for every visitor.

---

## Task 5: Usage headers on every API call

**Files:**
- Modify: `client/app/api/BaseAPI.js`, `client/app/plugins/api.ts`
- Test: `client/tests/api/BaseAPI.spec.js`

- [ ] **Step 1: Add failing tests** to `BaseAPI.spec.js`, following that file's existing way of mocking `ofetch`:

```js
  it('sends the usage headers the plugin supplies', async () => {
    const api = new BaseAPI({ base: 'https://x', getUsageHeaders: () => ({ 'X-Usage-Client': 'nuxt', 'X-Usage-Session': 'abc' }) })
    await api.$get('/api/v2/groups')

    expect(ofetch).toHaveBeenCalledWith('/api/v2/groups', expect.objectContaining({
      headers: { 'X-Usage-Client': 'nuxt', 'X-Usage-Session': 'abc' },
    }))
  })

  it('sends no usage headers by default', async () => {
    const api = new BaseAPI({ base: 'https://x' })
    await api.$get('/api/v2/groups')

    expect(ofetch).toHaveBeenCalledWith('/api/v2/groups', expect.objectContaining({ headers: {} }))
  })
```

- [ ] **Step 2: Run and see the first fail**

Run: `cd client && npx vitest run tests/api/BaseAPI.spec.js`

- [ ] **Step 3: Implement.** In the constructor:

```js
    this.getUsageHeaders = config.getUsageHeaders || (() => ({}))
```

Add `getUsageHeaders()` to the class comment's config list ("returns headers that tie this call to the visitor's usage session; see utils/usageLog.js"). In `$request`, replace `const headers = {}` with:

```js
    const headers = { ...this.getUsageHeaders() }
```

In `client/app/plugins/api.ts`, pass:

```ts
    getUsageHeaders: () => nuxtApp.$usage?.headers() ?? {},
```

`$usage` is provided by the plugin in Task 7. Until then the optional chaining returns `{}`.

- [ ] **Step 4: Run the whole client unit suite** (`npx vitest run`), since every API class goes through this. Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add client/app/api/BaseAPI.js client/app/plugins/api.ts client/tests/api/BaseAPI.spec.js
git commit -m "Usage log: API calls carry the usage session"
```

---

## Task 6: The client buffer

**Files:**
- Create: `client/app/utils/usageLog.js`
- Test: `client/tests/utils/usageLog.spec.js`

A plain module with everything it touches passed in, so it tests without Nuxt (the pattern of `utils/sentry.js`).

- [ ] **Step 1: Write the failing tests**

```js
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createUsageLog, viewportClass } from '~/utils/usageLog.js'

function memoryStorage() {
  const data = new Map()
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  }
}

describe('createUsageLog', () => {
  let send, storage, on, now, log

  beforeEach(() => {
    send = vi.fn().mockResolvedValue(202)
    storage = memoryStorage()
    on = true
    now = 1000
    let n = 0
    log = createUsageLog({
      send,
      storage,
      isOn: () => on,
      now: () => now,
      uuid: () => `uuid-${++n}`,
      getPage: () => 'dashboard',
    })
  })

  it('records nothing while off', async () => {
    on = false
    log.record('feature', { id: 'talk.open' })
    await log.flush()

    expect(send).not.toHaveBeenCalled()
    expect(log.headers()).toEqual({ 'X-Usage-Client': 'nuxt' })
    expect(storage.getItem('restarters-usage-session')).toBeNull()
  })

  it('sends buffered events in one batch with session, page and sequence', async () => {
    log.record('route', { name: 'dashboard' })
    now = 1500
    log.record('feature', { id: 'talk.open' })
    now = 2000
    await log.flush()

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toEqual({
      session: 'uuid-1',
      page: 'uuid-2',
      sent_at: 2000,
      events: [
        { ev: 'route', seq: 1, at: 1000, page: 'dashboard', name: 'dashboard' },
        { ev: 'feature', seq: 2, at: 1500, page: 'dashboard', id: 'talk.open' },
      ],
    })
  })

  it('sends nothing when there is nothing to send', async () => {
    await log.flush()
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps the session id for the tab and sends it as a header', () => {
    log.record('route', { name: 'dashboard' })

    expect(storage.getItem('restarters-usage-session')).toBe('uuid-1')
    expect(log.headers()).toEqual({ 'X-Usage-Client': 'nuxt', 'X-Usage-Session': 'uuid-1' })
    expect(log.sessionId()).toBe('uuid-1')
  })

  it('reuses a session id already in the tab', () => {
    storage.setItem('restarters-usage-session', 'earlier')
    expect(log.headers()['X-Usage-Session']).toBe('earlier')
  })

  it('sends at most 50 events a batch and the rest in the next', async () => {
    for (let i = 0; i < 60; i++) log.record('feature', { id: 'x' })
    await log.flush()
    await log.flush()

    expect(send.mock.calls[0][0].events).toHaveLength(50)
    expect(send.mock.calls[1][0].events).toHaveLength(10)
  })

  it('keeps only the newest 200 events', async () => {
    for (let i = 0; i < 250; i++) log.record('feature', { id: 'x' })
    await log.flush()

    expect(send.mock.calls[0][0].events[0].seq).toBe(51)
  })

  it('keeps events when the send fails, and tries again later', async () => {
    send.mockResolvedValueOnce(null)
    log.record('feature', { id: 'x' })
    await log.flush()
    await log.flush()

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0].events).toHaveLength(1)
  })

  it('drops a batch the server refuses as bad, so it is not sent for ever', async () => {
    send.mockResolvedValueOnce(422)
    log.record('feature', { id: 'x' })
    await log.flush()
    await log.flush()

    expect(send).toHaveBeenCalledTimes(1)
  })

  it('stops for this page load when the server says not found or forbidden', async () => {
    send.mockResolvedValueOnce(404)
    log.record('feature', { id: 'x' })
    await log.flush()
    log.record('feature', { id: 'y' })
    await log.flush()

    expect(send).toHaveBeenCalledTimes(1)
  })

  it('never throws when the sender throws', async () => {
    send.mockRejectedValueOnce(new Error('blocked'))
    log.record('feature', { id: 'x' })

    await expect(log.flush()).resolves.toBeUndefined()
  })

  it('forgets everything when recording is switched off', async () => {
    log.record('feature', { id: 'x' })
    log.forget()
    await log.flush()

    expect(send).not.toHaveBeenCalled()
    expect(storage.getItem('restarters-usage-session')).toBeNull()
  })

  it('does not send two batches at once', async () => {
    let finish
    send.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    log.record('feature', { id: 'x' })
    const first = log.flush()
    log.record('feature', { id: 'y' })
    const second = log.flush()
    finish(202)
    await Promise.all([first, second])

    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('viewportClass', () => {
  it('uses the Bootstrap breakpoints', () => {
    expect(viewportClass(390)).toBe('xs')
    expect(viewportClass(576)).toBe('sm')
    expect(viewportClass(768)).toBe('md')
    expect(viewportClass(992)).toBe('lg')
    expect(viewportClass(1440)).toBe('xl')
  })
})
```

- [ ] **Step 2: Run and see them fail**

Run: `cd client && npx vitest run tests/utils/usageLog.spec.js`
Expected: cannot resolve `~/utils/usageLog.js`.

- [ ] **Step 3: Write the module**

```js
// The browser's half of the usage log (docs/usage-logging.md): a small buffer of what the visitor
// did, sent to POST /api/v2/usage in batches.
//
// Only events the server cannot see go here: pages viewed, clicks, links out. API calls are
// recorded by the server (app/Http/Middleware/RecordUsage.php) and joined by the session id that
// headers() adds to every call. Recording them here too would count them twice.
//
// Nothing in this file may throw, log to the console or report to Sentry.

const SESSION_KEY = 'restarters-usage-session'
const MAX_BUFFER = 200
// fetch({ keepalive: true }) is refused once 64 KB is in flight across all such requests.
const MAX_BATCH = 50

export function viewportClass(width) {
  if (width < 576) return 'xs'
  if (width < 768) return 'sm'
  if (width < 992) return 'md'
  if (width < 1200) return 'lg'
  return 'xl'
}

/**
 * options:
 *   send(batch, { unloading }) - posts a batch; resolves to the HTTP status, or null when unanswered
 *   storage                    - sessionStorage (one session per tab)
 *   isOn()                     - true when the server flag is on and the visitor accepted analytics cookies
 *   now()                      - ms
 *   uuid()                     - a new UUID
 *   getPage()                  - the current route name
 */
export function createUsageLog({ send, storage, isOn, now, uuid, getPage }) {
  let buffer = []
  let seq = 0
  let pageId = null
  let sending = false
  let stopped = false

  function sessionId() {
    if (!isOn()) return null

    try {
      let id = storage.getItem(SESSION_KEY)
      if (!id) {
        id = uuid()
        storage.setItem(SESSION_KEY, id)
      }
      return id
    } catch {
      // Storage refused (private mode, embedded frame): no session, so nothing is recorded.
      return null
    }
  }

  function headers() {
    // X-Usage-Client says "the web client" and nothing about the visitor, so it is always sent.
    const id = sessionId()
    return id ? { 'X-Usage-Client': 'nuxt', 'X-Usage-Session': id } : { 'X-Usage-Client': 'nuxt' }
  }

  function record(ev, fields = {}) {
    if (stopped || !isOn()) return

    buffer.push({ ev, seq: ++seq, at: now(), page: getPage(), ...fields })

    if (buffer.length > MAX_BUFFER) {
      buffer = buffer.slice(-MAX_BUFFER)
    }
  }

  async function flush({ unloading = false } = {}) {
    if (sending || stopped || buffer.length === 0 || !isOn()) return

    const session = sessionId()
    if (!session) return

    pageId = pageId || uuid()
    const events = buffer.slice(0, MAX_BATCH)
    sending = true

    let status = null
    try {
      status = await send({ session, page: pageId, sent_at: now(), events }, { unloading })
    } catch {
      status = null
    }

    sending = false

    if (status === 401 || status === 403 || status === 404) {
      // Not wanted here (an older API, a gate in front of it): stop for this page load.
      stopped = true
      buffer = []
    } else if (status !== null && status !== 429 && status < 500) {
      // Taken, or refused as bad (413, 422): either way these are done with.
      const sent = new Set(events)
      buffer = buffer.filter((event) => !sent.has(event))
    }
    // Unanswered, 429 or 5xx: kept for the next flush.
  }

  function forget() {
    buffer = []
    try {
      storage.removeItem(SESSION_KEY)
    } catch {
      // Nothing to remove.
    }
  }

  return { record, flush, forget, headers, sessionId }
}
```

- [ ] **Step 4: Run the tests and see them pass**

- [ ] **Step 5: Commit**

```bash
git add client/app/utils/usageLog.js client/tests/utils/usageLog.spec.js
git commit -m "Usage log: client buffer"
```

---

## Task 7: Capturing pages and clicks

**Files:**
- Create: `client/app/utils/usageClick.js`, `client/app/plugins/usage.client.ts`, `client/app/composables/useUsage.js`
- Modify: `client/app/utils/sentry.js`
- Test: `client/tests/utils/usageClick.spec.js`, `client/tests/plugins/usage.spec.js`, `client/tests/utils/sentry.spec.js`

### 7a. What a click is recorded as

The rule: read attributes, never text. In order:

1. Nearest ancestor with `data-usage="area.thing"`: `{ kind: 'usage', id }`.
2. Nearest ancestor with `data-testid`: `{ kind: 'testid', id }`.
3. Nearest `<a href>` to this site: `{ kind: 'link', to: <route name> }`.
4. Nearest `<a href>` to another host: `{ kind: 'external', host }`.
5. Anything else: not recorded.

Anything inside an element marked `data-usage-skip` is never recorded.

- [ ] **Step 1: Write the failing tests**

```js
import { describe, expect, it } from 'vitest'
import { describeClick } from '~/utils/usageClick.js'

const location = new URL('https://restarters.net/dashboard')
const resolve = (path) => ({ '/group/view/12': 'group-view-id', '/party/all': 'party-all' })[path] ?? null

function el(html, selector) {
  document.body.innerHTML = html
  return document.querySelector(selector)
}

describe('describeClick', () => {
  it('prefers data-usage on the element or an ancestor', () => {
    const target = el('<button data-usage="talk.topic" data-testid="t"><span id="x">Jane’s topic</span></button>', '#x')
    expect(describeClick(target, { location, resolve })).toEqual({ kind: 'usage', id: 'talk.topic' })
  })

  it('falls back to data-testid', () => {
    const target = el('<a data-testid="nav-talk" href="https://talk.restarters.net"><b id="x">Talk</b></a>', '#x')
    expect(describeClick(target, { location, resolve })).toEqual({ kind: 'testid', id: 'nav-talk' })
  })

  it('records an in-app link by the name of the route it leads to, never its path', () => {
    const target = el('<a href="/group/view/12?tab=events" id="x">Hackney Fixers</a>', '#x')
    expect(describeClick(target, { location, resolve })).toEqual({ kind: 'link', to: 'group-view-id' })
  })

  it('records a link out by its host only', () => {
    const target = el('<a href="https://wiki.restarters.net/Laptop_repair?user=jane" id="x">Wiki</a>', '#x')
    expect(describeClick(target, { location, resolve })).toEqual({ kind: 'external', host: 'wiki.restarters.net' })
  })

  it('records nothing for an in-app link to no known page', () => {
    const target = el('<a href="/nope" id="x">x</a>', '#x')
    expect(describeClick(target, { location, resolve })).toBeNull()
  })

  it('records nothing for plain text or an untagged button', () => {
    expect(describeClick(el('<p id="x">text</p>', '#x'), { location, resolve })).toBeNull()
    expect(describeClick(el('<button id="x">Save</button>', '#x'), { location, resolve })).toBeNull()
  })

  it('records nothing inside data-usage-skip', () => {
    const target = el('<div data-usage-skip><button data-usage="a.b" id="x">x</button></div>', '#x')
    expect(describeClick(target, { location, resolve })).toBeNull()
  })

  it('ignores mailto and other non-web links', () => {
    const target = el('<a href="mailto:jane@example.com" id="x">mail</a>', '#x')
    expect(describeClick(target, { location, resolve })).toBeNull()
  })

  it('drops an id that could not pass the server', () => {
    const target = el('<button data-usage="Jane Bloggs" id="x">x</button>', '#x')
    expect(describeClick(target, { location, resolve })).toBeNull()
  })
})
```

- [ ] **Step 2: Run and see them fail** (`npx vitest run tests/utils/usageClick.spec.js`).

- [ ] **Step 3: Write it**

```js
// Turns a clicked element into a usage event by reading attributes only. It never reads text:
// link and button text holds people's and groups' names.

// The same pattern the server enforces (app/Services/Usage/UsageEvents.php).
export const SAFE = /^[A-Za-z0-9_.:/[\]-]{1,100}$/

/**
 * target   - the element clicked
 * location - window.location
 * resolve  - (path) => route name, or null when no page matches
 */
export function describeClick(target, { location, resolve }) {
  if (!target?.closest || target.closest('[data-usage-skip]')) return null

  const tagged = target.closest('[data-usage]')
  if (tagged) {
    const id = tagged.getAttribute('data-usage')
    return SAFE.test(id) ? { kind: 'usage', id } : null
  }

  const tested = target.closest('[data-testid]')
  if (tested) {
    const id = tested.getAttribute('data-testid')
    return SAFE.test(id) ? { kind: 'testid', id } : null
  }

  const link = target.closest('a[href]')
  if (!link) return null

  let url
  try {
    url = new URL(link.getAttribute('href'), location.href)
  } catch {
    return null
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  if (url.host !== location.host) {
    return SAFE.test(url.hostname) ? { kind: 'external', host: url.hostname } : null
  }

  const to = resolve(url.pathname)
  return to && SAFE.test(to) ? { kind: 'link', to } : null
}
```

- [ ] **Step 4: Run and see them pass. Commit.**

```bash
git add client/app/utils/usageClick.js client/tests/utils/usageClick.spec.js
git commit -m "Usage log: describe a click from attributes only"
```

### 7b. Sentry breadcrumbs

- [ ] **Step 5: Add a failing test** to `client/tests/utils/sentry.spec.js`, inside `describe('sentryOptions'`:

```js
  it('keeps the usage log’s own posts out of the breadcrumb trail', () => {
    const options = sentryOptions(config, () => true)
    const post = { category: 'fetch', data: { url: 'https://restarters.net/api/v2/usage', method: 'POST' } }
    const other = { category: 'fetch', data: { url: 'https://restarters.net/api/v2/groups', method: 'GET' } }

    expect(options.beforeBreadcrumb(post)).toBeNull()
    expect(options.beforeBreadcrumb(other)).toBe(other)
    expect(options.beforeBreadcrumb({ category: 'ui.click' })).toEqual({ category: 'ui.click' })
  })
```

- [ ] **Step 6: Implement** in `client/app/utils/sentry.js`, in the object `sentryOptions` returns:

```js
    // The usage log posts every few seconds; left in, it pushes everything useful out of the trail.
    beforeBreadcrumb(breadcrumb) {
      return /\/api\/v2\/usage(\?|$)/.test(breadcrumb?.data?.url ?? '') ? null : breadcrumb
    },
```

- [ ] **Step 7: Run `npx vitest run tests/utils/sentry.spec.js`. Expected: pass. Commit.**

```bash
git add client/app/utils/sentry.js client/tests/utils/sentry.spec.js
git commit -m "Usage log: keep its posts out of Sentry breadcrumbs"
```

### 7c. The plugin

- [ ] **Step 8: Write the failing plugin tests** in `client/tests/plugins/usage.spec.js`, on the pattern of `client/tests/plugins/session.spec.js` (stub `defineNuxtPlugin`, `useRuntimeConfig`, and import the plugin's default export):

```js
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSessionStore } from '../../app/stores/session.js'

const consent = { value: true }
vi.mock('~/composables/useCookieConsent.js', () => ({
  useCookieConsent: () => ({ analyticsEnabled: consent }),
}))

const setTag = vi.fn()
vi.mock('@sentry/vue', () => ({ setTag: (...args) => setTag(...args) }))

describe('plugins/usage', () => {
  let afterEachHook, fetchMock, provided

  beforeEach(async () => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    useSessionStore().flags = { usage: true }
    useSessionStore().site = { shortname: 'repairtogether' }
    consent.value = true
    sessionStorage.clear()
    setTag.mockClear()

    fetchMock = vi.fn().mockResolvedValue({ status: 202 })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('defineNuxtPlugin', (plugin) => plugin)
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBase: 'https://restarters.net', buildId: 'abc1234' } }))

    const router = {
      currentRoute: { value: { name: 'dashboard' } },
      afterEach: (fn) => (afterEachHook = fn),
      resolve: (path) => ({ name: path === '/party/all' ? 'party-all' : undefined }),
    }
    const nuxtApp = { $router: router, $i18n: { locale: { value: 'fr-BE' } }, $pinia: undefined }

    vi.resetModules()
    const plugin = (await import('../../app/plugins/usage.client.ts')).default
    provided = plugin.setup(nuxtApp).provide
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  const sentEvents = () => fetchMock.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)

  it('records the session and each page by route name, and posts them', async () => {
    afterEachHook({ name: 'dashboard' }, { name: undefined })
    afterEachHook({ name: 'group-view-id' }, { name: 'dashboard' })
    await vi.advanceTimersByTimeAsync(10000)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://restarters.net/api/v2/usage')
    expect(init.method).toBe('POST')
    expect(init.keepalive).toBe(true)

    const events = sentEvents()
    expect(events[0]).toMatchObject({ ev: 'session', build: 'abc1234', locale: 'fr-BE', site: 'repairtogether', automated: false })
    expect(events[1]).toMatchObject({ ev: 'route', name: 'dashboard' })
    expect(events[2]).toMatchObject({ ev: 'route', name: 'group-view-id', from: 'dashboard' })
  })

  it('records a click on a tagged element', async () => {
    document.body.innerHTML = '<button data-usage="talk.topic" id="x">Jane’s topic</button>'
    document.querySelector('#x').click()
    await vi.advanceTimersByTimeAsync(10000)

    expect(sentEvents()).toContainEqual(expect.objectContaining({ ev: 'click', kind: 'usage', id: 'talk.topic' }))
    expect(JSON.stringify(sentEvents())).not.toContain('Jane')
  })

  it('records an explicit feature use', async () => {
    provided.usage.feature('talk.open')
    await vi.advanceTimersByTimeAsync(10000)

    expect(sentEvents()).toContainEqual(expect.objectContaining({ ev: 'feature', id: 'talk.open' }))
  })

  it('sends the bearer token when logged in', async () => {
    const { useAuthStore } = await import('../../app/stores/auth.js')
    useAuthStore().token = 'tok'
    provided.usage.feature('talk.open')
    await vi.advanceTimersByTimeAsync(10000)

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok')
  })

  it('posts what is waiting when the tab is hidden', async () => {
    provided.usage.feature('talk.open')
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('records and posts nothing without analytics consent', async () => {
    consent.value = false
    afterEachHook({ name: 'dashboard' }, { name: undefined })
    provided.usage.feature('talk.open')
    await vi.advanceTimersByTimeAsync(10000)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(provided.usage.headers()).toEqual({ 'X-Usage-Client': 'nuxt' })
  })

  it('records and posts nothing when the server flag is off', async () => {
    useSessionStore().flags = { usage: false }
    provided.usage.feature('talk.open')
    await vi.advanceTimersByTimeAsync(10000)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forgets the session the moment consent is withdrawn', async () => {
    provided.usage.feature('talk.open')
    expect(sessionStorage.getItem('restarters-usage-session')).not.toBeNull()

    consent.value = false
    provided.usage.consentChanged()

    expect(sessionStorage.getItem('restarters-usage-session')).toBeNull()
    await vi.advanceTimersByTimeAsync(10000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('tags Sentry with the usage session so an error can be joined to it', () => {
    provided.usage.feature('talk.open')
    expect(setTag).toHaveBeenCalledWith('usage_session', expect.any(String))
  })

  it('a failing post is silent', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    provided.usage.feature('talk.open')
    await vi.advanceTimersByTimeAsync(10000)

    expect(error).not.toHaveBeenCalled()
  })
})
```

The mocked `consent` here is a plain object, so the plugin's `watch` on it does not fire; that is why the plugin exposes `consentChanged()` and the test calls it. In the app the `watch` calls the same function.

- [ ] **Step 9: Run and see them fail** (`npx vitest run tests/plugins/usage.spec.js`).

- [ ] **Step 10: Write the plugin**

```ts
import * as Sentry from '@sentry/vue'
import { watch } from 'vue'
import type { Router } from 'vue-router'
import { useCookieConsent } from '~/composables/useCookieConsent.js'
import { useAuthStore } from '~/stores/auth.js'
import { useSessionStore } from '~/stores/session.js'
import { describeClick } from '~/utils/usageClick.js'
import { createUsageLog, viewportClass } from '~/utils/usageLog.js'

// Feature-usage recording (docs/usage-logging.md): pages viewed, clicks and links out, posted in
// batches to POST /api/v2/usage. On only when the server says so (flags.usage, production only)
// and the visitor accepted analytics cookies.
//
// The post is a plain fetch, not $api: a usage post must never raise an APIError, show a toast,
// log anyone out or reach Sentry.
const FLUSH_MS = 10000

export default defineNuxtPlugin({
  name: 'usage',
  setup(nuxtApp) {
    const config = useRuntimeConfig().public
    const router = nuxtApp.$router as Router
    const { analyticsEnabled } = useCookieConsent()

    const isOn = () => Boolean(useSessionStore().flags?.usage) && Boolean(analyticsEnabled.value)

    async function send(batch: object, { unloading }: { unloading: boolean }) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
      const token = useAuthStore().token
      if (token) headers.Authorization = `Bearer ${token}`

      try {
        // keepalive lets the post outlive the page. sendBeacon cannot carry the Authorization header.
        const response = await fetch(`${config.apiBase}/api/v2/usage`, {
          method: 'POST',
          headers,
          body: JSON.stringify(batch),
          keepalive: true,
          credentials: 'omit',
          priority: unloading ? 'high' : 'low',
        } as RequestInit)
        return response.status
      } catch {
        return null
      }
    }

    const log = createUsageLog({
      send,
      storage: window.sessionStorage,
      isOn,
      now: () => Date.now(),
      uuid: () => crypto.randomUUID(),
      getPage: () => String(router.currentRoute.value?.name ?? ''),
    })

    let started = false

    // The first event of a page load says what kind of visit this is. Recorded lazily, because the
    // session flag and the site arrive with /api/v2/session after this plugin is set up.
    function start() {
      if (started || !isOn()) return
      started = true

      let referrerHost = ''
      try {
        referrerHost = document.referrer ? new URL(document.referrer).hostname : ''
      } catch {
        referrerHost = ''
      }

      log.record('session', {
        build: String(config.buildId ?? ''),
        locale: String((nuxtApp.$i18n as { locale?: { value?: string } })?.locale?.value ?? ''),
        viewport: viewportClass(window.innerWidth),
        automated: navigator.webdriver === true,
        referrer_host: referrerHost,
        site: String(useSessionStore().site?.shortname ?? ''),
      })

      const id = log.sessionId()
      if (id) Sentry.setTag('usage_session', id)
    }

    function record(ev: string, fields: Record<string, unknown>) {
      start()
      log.record(ev, fields)
    }

    router.afterEach((to, from) => {
      const fields: Record<string, unknown> = { name: String(to.name ?? '') }
      if (from?.name) fields.from = String(from.name)
      record('route', fields)
    })

    // Capture phase: a handler that stops the click from bubbling does not hide it.
    document.addEventListener(
      'click',
      (event) => {
        try {
          const click = describeClick(event.target as Element, {
            location: window.location,
            resolve: (path: string) => (router.resolve(path)?.name as string) ?? null,
          })
          if (click) record('click', click)
        } catch {
          // Never let recording break a click.
        }
      },
      { capture: true, passive: true },
    )

    setInterval(() => log.flush(), FLUSH_MS)

    // pagehide and visibilitychange, not unload/beforeunload: those do not fire reliably on phones
    // and stop the page going into the back/forward cache.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') log.flush({ unloading: true })
    })
    window.addEventListener('pagehide', () => log.flush({ unloading: true }))

    function consentChanged() {
      if (!analyticsEnabled.value) {
        log.forget()
        started = false
        Sentry.setTag('usage_session', undefined)
      }
    }

    watch(analyticsEnabled, consentChanged)

    return {
      provide: {
        usage: {
          feature: (id: string) => record('feature', { id }),
          headers: () => log.headers(),
          consentChanged,
        },
      },
    }
  },
})
```

Notes for the implementer:
- `config.buildId`: check whether `runtimeConfig.public` already carries a build id or commit SHA (the branch banner uses a branch label). If not, add `buildId: process.env.NUXT_PUBLIC_BUILD_ID || ''` to `client/nuxt.config.ts` and leave setting it to the deploy; an empty build is dropped by the whitelist and that is fine.
- `router.resolve()` on a path with no page returns the catch-all or an unnamed match depending on how the pages are set up. Make `resolve` return `null` for a missing page and for the catch-all route; check the catch-all's route name in `client/app/pages` and exclude it.
- Plugin order: default order is fine. It must not be before the router (order -20). `api.ts` reads `nuxtApp.$usage` lazily on each call, so the two plugins can load in either order.
- A click that leads straight to a navigation is recorded with `page` set to the page it happened on, because the click listener runs before the router moves.

- [ ] **Step 11: Write the composable**

`client/app/composables/useUsage.js`:

```js
// Records an explicit feature use that a click alone does not describe (docs/usage-logging.md).
// The id must be listed in client/usage-registry.json. Safe to call anywhere: without the plugin
// (unit tests, server render) it does nothing.
export function useUsage() {
  const usage = useNuxtApp().$usage

  return {
    feature: (id) => usage?.feature(id),
  }
}
```

- [ ] **Step 12: Run the plugin tests, then the whole client suite. Expected: pass.**

- [ ] **Step 13: Commit**

```bash
git add client/app/plugins/usage.client.ts client/app/composables/useUsage.js client/tests/plugins/usage.spec.js client/nuxt.config.ts
git commit -m "Usage log: record pages, clicks and feature uses in the client"
```

---

## Task 8: Tag Talk and wiki, and keep a registry

The clicks that already have a `data-testid` or are plain links are recorded with no further work. This task tags the things the meeting asked about by name, so they have stable ids that survive a test id being renamed, and adds the registry that later lets "never used" show as zero.

**Files:**
- Create: `client/usage-registry.json`, `client/tests/usageRegistry.spec.js`
- Modify: `client/app/composables/useSsoBridge.js` and the components below

- [ ] **Step 1: Write the registry**

```json
{
  "talk.open": "Went to Talk through the sign-on bridge (any Talk link)",
  "wiki.open": "Went to the wiki through the sign-on bridge",
  "talk.nav": "Talk in the top navigation",
  "wiki.nav": "Wiki in the top navigation",
  "talk.notification": "A Talk notification in the notifications menu",
  "talk.dashboard-topic": "A Talk topic on the dashboard",
  "talk.dashboard-more": "The link to more Talk discussion on the dashboard",
  "talk.event-thread": "The event's conversation on Talk, from the event page",
  "talk.group-thread": "The group's discussion on Talk, from the group page",
  "talk.email-preferences": "Talk email preferences, from the profile",
  "calendar.copy-link": "Copied a calendar feed link, from the profile"
}
```

- [ ] **Step 2: Write the failing registry test**

```js
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import registry from '../usage-registry.json'
import { SAFE } from '~/utils/usageClick.js'

function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(vue|js|ts)$/.test(name) ? [path] : []
  })
}

const used = new Set()
for (const file of sources(join(__dirname, '../app'))) {
  const text = readFileSync(file, 'utf8')
  for (const match of text.matchAll(/data-usage="([^"]+)"/g)) used.add(match[1])
  for (const match of text.matchAll(/\bfeature\(\s*['"]([^'"]+)['"]/g)) used.add(match[1])
}

// The usage table is built from this registry, so an id used in the code but missing here would
// be counted under no feature, and an id here that nothing emits would read as "never used" for ever.
describe('usage registry', () => {
  it('lists every id the code emits', () => {
    expect([...used].filter((id) => !(id in registry))).toEqual([])
  })

  it('lists nothing the code no longer emits', () => {
    expect(Object.keys(registry).filter((id) => !used.has(id))).toEqual([])
  })

  it('holds only ids the server will accept, each with a description', () => {
    for (const [id, description] of Object.entries(registry)) {
      expect(id).toMatch(SAFE)
      expect(id).toMatch(/^[a-z0-9-]+\.[a-z0-9-]+$/)
      expect(description.length).toBeGreaterThan(10)
    }
  })

  it('is not bound dynamically, which this test could not see', () => {
    for (const file of sources(join(__dirname, '../app'))) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/:data-usage=|v-bind:data-usage=/)
    }
  })
})
```

- [ ] **Step 3: Run and see it fail** (`npx vitest run tests/usageRegistry.spec.js`): the second test lists all eleven ids as unused.

- [ ] **Step 4: Add the two explicit events in `useSsoBridge.js`.** At the top of `goTo(redirect, ...)`, before the ticket request:

```js
    // Which of the two integrations people actually go to (docs/usage-logging.md).
    const { feature } = useUsage()
    if (isTalkUrl(redirect)) {
      feature('talk.open')
    } else if (isWikiUrl(redirect)) {
      feature('wiki.open')
    }
```

`isTalkUrl` exists. Add `isWikiUrl` beside it, comparing against the session store's `config.wiki_url` in the same way `isTalkUrl` compares against `config.discourse_url`, with a test in the composable's existing spec file (`client/tests/composables/`), following the `isTalkUrl` tests there. Read the whole of `goTo` first: Talk links arrive both as a Talk URL and as `…/session/sso?return_path=…`, and both must count as Talk.

- [ ] **Step 5: Add `data-usage` attributes.** One static attribute on each element; do not change behaviour or remove `data-testid`.

| Id | Where |
|---|---|
| `talk.nav`, `wiki.nav` | `client/app/components/AppNavbar.vue`, the elements with `data-testid="nav-talk"` and `"nav-wiki"` |
| `talk.notification` | `client/app/components/AppNotifications.vue`, each Discourse notification link |
| `talk.dashboard-topic` | `client/app/components/dashboard/DashboardTalkTopic.vue`, the topic link |
| `talk.dashboard-more` | `DashboardWhatsHappening.vue` and `DashboardRightSidebar.vue`, the links to Talk |
| `talk.event-thread` | `client/app/pages/party/view/[id].vue` and `components/events/EventDetailsPanel.vue`, the link or button to the event's Talk thread |
| `talk.group-thread` | `client/app/pages/group/view/[id].vue`, the link to the group's Talk discussion |
| `talk.email-preferences` | `client/app/components/profile/EmailPreferencesTab.vue`, the link out to Talk's preferences |
| `calendar.copy-link` | `client/app/components/profile/CalendarsTab.vue`, the copy buttons |

Find each with `grep -n "goToTalk\|followTalkLink\|goTo(" client/app -r`. If a touchpoint in the table turns out not to exist or to be several different things, change the registry to match what is there and say so in the commit message; the registry test keeps code and registry in step either way.

- [ ] **Step 6: Run the registry test and the full client suite. Expected: pass.**

- [ ] **Step 7: Commit**

```bash
git add client/usage-registry.json client/tests/usageRegistry.spec.js client/app client/tests
git commit -m "Usage log: stable ids for Talk and wiki touchpoints, with a registry"
```

---

## Task 9: Shipping to Loki

Nothing in this task can be unit-tested. Validate each file with the tool named in its step.

**Files:**
- Create: `docker/alloy-usage.alloy`, `docker/alloy-run.sh`, `.fly/loki/fly.toml`, `.fly/loki/loki.yaml`, `.fly/loki/Dockerfile`
- Modify: `.fly/scripts/startup.sh`, `Dockerfile.fly`, `docker/supervisord-fly.conf`, `fly.toml`

- [ ] **Step 1: Make the directory at start.** `/var/log` is a volume, so the directory cannot come from the image. In `.fly/scripts/startup.sh`, after the `/var/log/laravel` block:

```bash
# Usage log (docs/usage-logging.md): php-fpm writes dated files here, Alloy reads them.
# setgid so files written by www-data stay readable by the alloy group.
mkdir -p /var/log/usage /var/lib/alloy
chown www-data:www-data /var/log/usage
chmod 2750 /var/log/usage
```

Alloy runs as root in this container (Step 4), so no extra group is needed. `docker/preview-startup.sh` and `docker/yesterday-startup.sh` are left alone: usage logging is off there.

- [ ] **Step 2: Prune by cron.** In `Dockerfile.fly`, add one entry to the `printf ... | crontab -` line, and extend the comment above it:

```
23 * * * * find /var/log/usage -name 'usage-*.jsonl' -mtime +2 -delete\n
```

This is a cron line and not a scheduled artisan command because the Laravel scheduler does not currently run on Fly. It is not in `logrotate-fly.conf` because `copytruncate` under a tailer loses or repeats lines; a new file each day needs no rotation.

- [ ] **Step 3: Write the Alloy config.** Start from the working one at `/home/edward/migrating-dragons/ops/alloy/activity-log.alloy` (same envelope) and change only the labels, the metadata list and the auth. Check each block against the Alloy documentation for the version you pin; do not trust memory for attribute names.

`docker/alloy-usage.alloy`:

```alloy
// Grafana Alloy: sends the usage log's files to Loki (docs/usage-logging.md).
//
// app/Services/Usage/UsageLogWriter.php writes one JSON line per event:
//   {"ts_ns":"<epoch ns>","labels":{"app":..,"env":..,"source":..},
//    "metadata":{"ev":..,"user_id":..,"session_id":..,"route":..,"action":..},"line":"<event json>"}
//
// Exactly three labels reach Loki. Alloy makes a label only of what stage.labels lists, so
// nothing per user or per session can become one by accident.
//
// Alloy keeps no copy of the events: the files are the only buffer and cron deletes them after
// 2 days. While Loki is down Alloy retries the same batch and stops reading; the files wait.

logging {
	level  = "warn"
	format = "logfmt"
}

local.file_match "usage" {
	path_targets = [{
		"__path__" = "/var/log/usage/usage-*.jsonl",
	}]
}

loki.source.file "usage" {
	targets       = local.file_match.usage.targets
	forward_to    = [loki.process.usage.receiver]
	tail_from_end = false
}

loki.process "usage" {
	forward_to = [loki.write.usage.receiver]

	stage.json {
		expressions = {
			ts_ns      = "ts_ns",
			app        = "labels.app",
			env        = "labels.env",
			source     = "labels.source",
			ev         = "metadata.ev",
			user_id    = "metadata.user_id",
			session_id = "metadata.session_id",
			route      = "metadata.route",
			action     = "metadata.action",
			line       = "line",
		}
		drop_malformed = true
	}

	stage.labels {
		values = {
			app    = "",
			env    = "",
			source = "",
		}
	}

	// A line without our labels is not ours. Dropped here so Loki never refuses its whole batch.
	stage.match {
		selector            = "{filename=~\".+\", source=\"\"}"
		action              = "drop"
		drop_counter_reason = "usage_missing_labels"
	}

	stage.structured_metadata {
		values = {
			ev         = "",
			user_id    = "",
			session_id = "",
			route      = "",
			action     = "",
		}
	}

	stage.label_drop {
		values = ["filename"]
	}

	stage.timestamp {
		source = "ts_ns"
		format = "UnixNs"
	}

	stage.output {
		source = "line"
	}
}

loki.write "usage" {
	endpoint {
		url = sys.env("USAGE_LOKI_URL") + "/loki/api/v1/push"

		batch_size          = "512KiB"
		batch_wait          = "2s"
		remote_timeout      = "10s"
		max_backoff_retries = 0
		min_backoff_period  = "1s"
		max_backoff_period  = "1m"
	}
}
```

Validate: `alloy fmt docker/alloy-usage.alloy` (run the pinned Alloy image locally: `docker run --rm -v "$PWD/docker:/c" grafana/alloy:<version> fmt /c/alloy-usage.alloy`). This one-off `docker run` of a third-party image is not the project's containers, so the "always use task" rule does not apply to it.

- [ ] **Step 4: Run Alloy under supervisord, idle when there is no Loki.**

`docker/alloy-run.sh`:

```bash
#!/usr/bin/env bash
# Runs Alloy for the usage log when this deployment has a Loki to send to (USAGE_LOKI_URL).
# Without one (previews, yesterday, local) it idles, so supervisord has nothing to restart.
if [ -z "${USAGE_LOKI_URL:-}" ]; then
    exec sleep infinity
fi

exec nice -n 19 /usr/local/bin/alloy run /etc/alloy/usage.alloy \
    --storage.path=/var/lib/alloy \
    --server.http.listen-addr=127.0.0.1:12345 \
    --disable-reporting
```

`/var/lib/alloy` holds Alloy's positions file. It is on the root filesystem, so after a deploy Alloy re-reads the files still on the volume from the start and Loki receives up to 2 days again. Loki drops an entry identical in stream, timestamp and content to one it holds, so this does not double the figures. Confirm that in Step 8 rather than assuming it; if it does not hold, move the storage path to `/var/log/alloy` on the volume.

In `Dockerfile.fly`, in the runtime stage (pin the version; take the current stable release and its checksum from the Alloy releases page):

```dockerfile
# Grafana Alloy: sends the usage log to Loki (docker/alloy-usage.alloy).
ARG ALLOY_VERSION=<pin>
RUN curl -fsSL -o /tmp/alloy.zip "https://github.com/grafana/alloy/releases/download/v${ALLOY_VERSION}/alloy-linux-amd64.zip" \
    && echo "<sha256>  /tmp/alloy.zip" | sha256sum -c - \
    && unzip -q /tmp/alloy.zip -d /tmp && mv /tmp/alloy-linux-amd64 /usr/local/bin/alloy \
    && chmod +x /usr/local/bin/alloy && rm /tmp/alloy.zip
COPY docker/alloy-usage.alloy /etc/alloy/usage.alloy
COPY docker/alloy-run.sh /usr/local/bin/alloy-run.sh
RUN chmod +x /usr/local/bin/alloy-run.sh
```

Check that `unzip` and `curl` are installed in that stage; add them to the existing `apt-get install` line if not.

In `docker/supervisord-fly.conf`:

```ini
# Sends the usage log to Loki (docs/usage-logging.md). Idles when USAGE_LOKI_URL is unset.
[program:alloy]
command=/usr/local/bin/alloy-run.sh
autostart=true
autorestart=true
startretries=10
stdout_logfile=/dev/stdout
stdout_logfile_maxbytes=0
stderr_logfile=/dev/stderr
stderr_logfile_maxbytes=0
```

- [ ] **Step 5: Turn it on in production only.** In `fly.toml` `[env]`:

```toml
  USAGE_LOG_ENABLED = "true"
  USAGE_LOG_DIR = "/var/log/usage"
  USAGE_LOG_HOSTS = "restarters.net"
  USAGE_LOKI_URL = "http://restarters-loki.internal:3100"
```

Add the network sites' hosts to `USAGE_LOG_HOSTS` (see how `SessionController` resolves `site` from the host, and the networks' domains). Add nothing to `fly.preview.toml`, `fly-yesterday.toml` or the develop toml.

- [ ] **Step 6: The Loki app.**

`.fly/loki/Dockerfile`:

```dockerfile
FROM grafana/loki:<pin the current 3.x release>
COPY loki.yaml /etc/loki/loki.yaml
CMD ["-config.file=/etc/loki/loki.yaml"]
```

`.fly/loki/loki.yaml` (adapted from `/home/edward/migrating-dragons/ops/systemd/loki-live.yaml`, which runs in production there):

```yaml
auth_enabled: false
server:
  http_listen_address: "::"
  http_listen_port: 3100
  log_level: warn
common:
  path_prefix: /loki
  storage:
    filesystem:
      chunks_directory: /loki/chunks
      rules_directory: /loki/rules
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory
schema_config:
  configs:
    - from: 2026-12-01
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h
limits_config:
  allow_structured_metadata: true
  discover_service_name: []
  discover_log_levels: false
  max_line_size_truncate: true
  # 400 days, so a feature used once a year still shows.
  retention_period: 9600h
compactor:
  working_directory: /loki/compactor
  retention_enabled: true
  delete_request_store: filesystem
analytics:
  reporting_enabled: false
```

`http_listen_address: "::"` is needed because Fly's private network is IPv6 only.

`.fly/loki/fly.toml`:

```toml
# Loki for the usage log (docs/usage-logging.md). Private: no [http_service], so it has no public
# address and is reachable only from the organisation's other apps at restarters-loki.internal:3100.
app = "restarters-loki"
primary_region = "lhr"

[build]
  dockerfile = "Dockerfile"

[mounts]
  source = "loki_data"
  destination = "/loki"

[[vm]]
  size = "shared-cpu-1x"
  memory = "512mb"
```

- [ ] **Step 7: Commit the files.** Do not deploy anything.

```bash
git add docker/alloy-usage.alloy docker/alloy-run.sh .fly/loki .fly/scripts/startup.sh Dockerfile.fly docker/supervisord-fly.conf fly.toml
git commit -m "Usage log: Alloy ships the files to a private Loki"
```

- [ ] **Step 8: Rollout, for Edward to run or approve. Not part of coding.**

Creating `restarters-loki` is a new Fly app with a monthly cost (a shared-cpu-1x machine and a small volume) and deploying production is only done when asked. The order matters, because Alloy will retry for ever against a Loki that does not exist, which is harmless but noisy:

1. `fly apps create restarters-loki`, `fly volumes create loki_data --size 3 -a restarters-loki -r lhr`, `fly deploy -c .fly/loki/fly.toml` from `.fly/loki/`. Confirm no public IPs: `fly ips list -a restarters-loki` is empty.
2. Deploy production in the usual way (from the `production` branch, from a clean worktree, when asked).
3. Check on the machine: `ls -la /var/log/usage/` shows today's file growing; `curl -s 127.0.0.1:12345/metrics | grep loki_write_sent_entries_total` rises; `loki_write_dropped_entries_total` stays 0.
4. Check in Loki: `fly proxy 3100:3100 -a restarters-loki`, then
   `curl -G localhost:3100/loki/api/v1/query --data-urlencode 'query=sum by (source) (count_over_time({app="restarters"}[10m]))'` shows both `server` and `client`.
5. Check the duplicate claim from Step 4: note a 10-minute count, redeploy production, wait for Alloy to catch up, and run the same query for the same fixed time range. The count must be unchanged.
6. Check the labels have not grown: `curl localhost:3100/loki/api/v1/labels` lists `app`, `env`, `source` and nothing per user.

---

## Task 10: End-to-end check in the browser

**Files:**
- Create: `client/e2e/usage.test.js`

Usage logging is off in CI, so the test turns the client side on by rewriting the session response, and stands in for the endpoint.

- [ ] **Step 1: Write the test**

```js
import { test, expect } from './fixtures'

// The client's usage recording, end to end in a real browser: with the server flag on and analytics
// cookies accepted, visiting a page and clicking a tagged element posts a batch holding the route
// and the click, by name only.
test('usage: pages and clicks are posted once analytics cookies are accepted', async ({ page }) => {
  await page.route('**/api/v2/session*', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    json.data.flags = { ...json.data.flags, usage: true }
    await route.fulfill({ response, json })
  })

  const batches = []
  await page.route('**/api/v2/usage', async (route) => {
    batches.push(route.request().postDataJSON())
    await route.fulfill({ status: 202, json: { accepted: 1 } })
  })

  await page.context().addCookies([{
    name: 'gdprcookienotice',
    value: encodeURIComponent(JSON.stringify({ necessary: true, performace: true, analytics: true, marketing: false })),
    url: page.context()._options.baseURL ?? 'http://localhost:8004',
  }])

  await page.goto('/group/all')
  await page.getByTestId('nav-talk').first().click({ trial: false, noWaitAfter: true }).catch(() => {})

  // Leaving the tab posts what is waiting.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })

  await expect.poll(() => batches.flatMap((b) => b.events).map((e) => e.ev)).toContain('route')

  const events = batches.flatMap((b) => b.events)
  expect(events.find((e) => e.ev === 'route').name).toBe('group-all')
  expect(events.some((e) => e.ev === 'session')).toBe(true)
  expect(batches[0].session).toMatch(/^[0-9a-f-]{36}$/)
})

test('usage: nothing is posted without analytics consent', async ({ page }) => {
  await page.route('**/api/v2/session*', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    json.data.flags = { ...json.data.flags, usage: true }
    await route.fulfill({ response, json })
  })

  let posted = false
  await page.route('**/api/v2/usage', (route) => {
    posted = true
    return route.fulfill({ status: 202, json: { accepted: 0 } })
  })

  await page.goto('/group/all')
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(500)

  expect(posted).toBe(false)
})
```

Adapt to this suite's conventions before running: read `client/e2e/fixtures.js` and one existing test for how the base URL and cookies are set (replace the `_options.baseURL` line with whatever the fixtures expose), which public page is cheapest to load, and whether the navbar's Talk item is present for guests (if not, drop the click and keep the route assertion; the click path is covered by the plugin unit tests).

- [ ] **Step 2: Run it**

Run: `script -qec "task docker:test:playwright:client" /dev/null` (or the suite's single-file form if `Taskfile` offers one).
Expected: both pass. To see the first one fail for the right reason, comment out the `router.afterEach` block in the plugin and run again: the poll times out.

- [ ] **Step 3: Commit**

```bash
git add client/e2e/usage.test.js
git commit -m "Usage log: end-to-end check that the client posts batches"
```

---

## Task 11: Words

**Files:**
- Create: `docs/usage-logging.md`
- Modify: `client/i18n/locales/client-en.json`, `client-fr.json`, `client-fr-BE.json`, `docs/usage-instrumentation-design.md`

- [ ] **Step 1: Correct the cookie policy's analytics row.** The page says Google Analytics sets `_ga, _gat, _gid`. Nothing sets them. In `client-en.json` (`row_analytics_name`, `row_analytics_description`), replace with:

```json
"row_analytics_name": "restarters-usage-session (session storage)",
"row_analytics_description": "If you accept analytics cookies, we record which pages and features of the site are used, so that we can improve the ones people rely on and remove the ones nobody uses. We record the page or button, not what you type or read. This identifier lasts until you close the tab. The same choice controls whether errors in the site are reported to us.",
```

Translate both into `client-fr.json` and `client-fr-BE.json` (only French is translated by hand in this project; leave the other locales). Check the policy page (`client/app/pages/about/cookie-policy.vue`) for a "type" or "expiry" column that also needs a matching value.

This wording is a statement to the public about personal data. Flag it in the PR for Edward and Neil to approve; do not treat the test passing as approval.

- [ ] **Step 2: Run the translation checks**

Run: `cd client && npx vitest run` and `script -qec "task docker:run:artisan -- translations:check" /dev/null`
Expected: pass. If CI's `translations:export-client` check complains, the `client-*.json` files are hand-written and are not its output; read the failure before changing anything.

- [ ] **Step 3: Write `docs/usage-logging.md`** with these sections, in plain prose:

1. **What it is for** (two sentences) and what it is not (errors: Sentry; data changes: audits).
2. **The flow**: the diagram from section 1.3 of this plan.
3. **Event dictionary**: the two tables from section 2.
4. **Rules**: the nine decisions from section 1.4.
5. **Adding an event**: tag an element with a static `data-usage="area.thing"` or call `useUsage().feature('area.thing')`; add the id to `client/usage-registry.json`; the registry test fails until both agree. A new event type or field needs an entry in `UsageEvents::FIELDS` and a line in the dictionary.
6. **Reading it**: how to reach Loki (`fly proxy 3100:3100 -a restarters-loki`) and these queries:

```logql
# People who went to Talk, per week (excluding staff and scripts)
count(count by (user_id) (count_over_time({app="restarters", source="client"} | ev="feature" | json | id="talk.open" | role!="Administrator" [7d])))

# Calls per controller action, last 30 days: the server half of the feature table
sum by (action) (count_over_time({app="restarters", source="server"} | json | bot="false" [30d]))

# Pages by distinct sessions
count by (name) (count by (name, session_id) (count_over_time({app="restarters", source="client"} | ev="route" | json [7d])))
```

   Say that an action or registry id absent from the results is the "unused" answer, and that `docs/specs/manifest.json` lists every action with its user story. Run each query against real data during rollout and correct it if Loki rejects it.
7. **Privacy**: what is recorded for whom (the two consent tiers), what is never recorded, retention (2 days of files, 400 days in Loki), and erasure: a person's lines are deleted with Loki's delete API, `POST /loki/api/v1/delete?query={app="restarters"} | user_id="12"&start=0` (the compactor is configured for it), and the raw files age out in 2 days.
8. **Operations**: the checks from Task 9 Step 8; what is lost and when (a Loki outage longer than 2 days loses the oldest files; after an outage Loki may refuse entries more than an hour older than the newest it holds; a visit that begins on a missing page is not recorded by the client); CORS preflight note for network sites.
9. **Not collected yet**: scroll, input, hesitation and rage-click signals, with the Migrating Dragons finding that inferred signals were mostly wrong.

- [ ] **Step 4: Mark the July design.** At the top of `docs/usage-instrumentation-design.md`, under the status line:

```markdown
> **December 2026:** the capture layer described here (Matomo as the client transport, `data-flow`
> attributes on Blade pages, no ingestion endpoint) was written for the Blade site and is replaced
> for the Nuxt client by `docs/usage-logging.md`. The flow-mining and test-coverage parts below
> have not been built and would read from that log.
```

- [ ] **Step 5: Commit**

```bash
git add docs/usage-logging.md docs/usage-instrumentation-design.md client/i18n/locales/client-en.json client/i18n/locales/client-fr.json client/i18n/locales/client-fr-BE.json
git commit -m "Usage log: documentation and cookie policy wording"
```

---

## Task 12: Finish

- [ ] **Step 1: Check the living-specs gate.** Run `specs:extract --check` through a script file as in Task 3 Step 11 (`php artisan specs:extract --check > storage/specs-check.out 2>&1; echo "exit $?" >> storage/specs-check.out`), then read the last lines of the output file. Expected: `exit 0`.

- [ ] **Step 2: Check OpenAPI generation.** Run: `script -qec "task docker:test:phpunit -- --filter=SwaggerGenerateTest -d error_reporting=8191 --no-coverage" /dev/null`. Expected: pass.

- [ ] **Step 3: PHP style.** Run: `./tools/php-cs-fixer.phar fix --dry-run --diff app/Services/Usage app/Http/Middleware/RecordUsage.php app/Http/Controllers/API/UsageController.php`. Fix what it reports.

- [ ] **Step 4: Client lint and full unit suite.** Run: `cd client && npx eslint app tests && npx vitest run`. Expected: clean.

- [ ] **Step 5: Push and let CI run the full PHP and Playwright suites.** Use `~/.claude/bin/ci-status` to watch. A failure at "Start Docker services" with a 504 from pecl.php.net is a known flake: rerun the workflow.

- [ ] **Step 6: Rewrite the PR description** to the end state (what the code now does, as short bullets; no history). `gh pr edit` is broken on this repository: use `gh api repos/{owner}/{repo}/pulls/<number> -X PATCH -f body=...`. Keep the `postnuxt` label. List in the description the two things that need a person: approval of the cookie policy wording (Task 11) and the rollout (Task 9 Step 8).

---

## Open points for Edward

1. **Where Loki runs.** The plan creates a Fly app, `restarters-loki`, as the July design decided. It is a new running cost and a new thing to keep alive. The alternative is an existing Loki elsewhere, which would put Restart Project data on infrastructure outside its Fly organisation.
2. **Consent and the headline numbers.** With the two-tier rule, "people per week" counts only visitors who accepted analytics cookies. Request counts are complete either way. If a complete people count matters more, the rule to revisit is decision 2.
3. **Cookie policy wording** needs approval (Task 11 Step 1).
4. **How much to capture.** This records pages, tagged clicks, links and explicit feature uses. Migrating Dragons records much more (scroll, focus, input, struggle signals). Those answer "where do people struggle", which is a different question from "is this used", and they were the source of most of the false signals there. They can be added later without changing the pipeline.
5. **Loki as the long-term store.** Freegle keeps raw lines for 7 days and rolls them up nightly into SQL tables, because Loki was slow for trend questions at its volume. Restarters has far less traffic, so this plan keeps 400 days in Loki and leaves any rollup to the analysis work. That work should also check that collection itself is healthy (event counts against page views) before any figure is trusted.
