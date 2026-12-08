# Fly.io Deployment

How the application is built, run, and deployed on Fly.io.

---

## Environments

| App | Config | URL | Branch |
|---|---|---|---|
| `restarters-dev` | `fly.preview.toml` (template) | `restarters-dev.fly.dev` (sleeps when idle) | `develop` |
| `restarters-pr-<N>` | `fly.preview.toml` (template) | `restarters-pr-<N>.fly.dev` (sleeps when idle) | any PR labeled `preview` |
| `restarters-dev-mail` | `fly-mailpit.toml` | `restarters-dev-mail.fly.dev` | — |
| `restarters` | `fly.toml` | `restarters.net` | `production` |
| `restarters-db` | `fly-mysql.toml` | internal only | — |
| `restarters-pma` | `fly-pma.toml` | via `flyctl proxy` only | — |
| `restarters-yesterday` | `fly-yesterday.toml` | `yesterday.restarters.net` (sleeps when idle) | — |

**`develop` is deployed as a preview like any other branch.** `restarters-dev`
and the per-PR apps share one config template, one startup script, one
disposable database restored from the latest hourly production backup, and one
teardown mechanism — suspend on idle, wake on the next request. The only
develop-specific things are the app name and the fact that the app is
long-lived rather than destroyed when a PR closes. There is no
nightly stop job and no separate dev database app; both were retired when
develop became a preview branch.

All apps run in the `lhr` (London) region. The production DB is on a private 6PN network (`restarters-db.internal`) — only reachable by other apps in the same Fly organisation, not from the public internet. Preview apps (including `restarters-dev`) never touch it: they run their own embedded MariaDB on `127.0.0.1`.

---

## Docker Build (`Dockerfile.fly`)

Two-stage build:

**Stage 1 — builder** (`php:8.2-cli`):
- `composer install --no-dev`
- `npm ci` + `npm run production` (Vite build)
- `php artisan lang:js` (JS translations)
- `php artisan l5-swagger:generate` (API docs)
- PHP extensions: `pdo_mysql bcmath zip intl gd exif` (exif required by Intervention Image's `orientate()`)
- Output: compiled assets in `public/build/`, vendor autoload, swagger JSON

**Stage 2 — runtime** (`php:8.2-fpm`):
- Copies built assets from stage 1
- Installs nginx, supervisord, cron, sysstat, rclone, mysql-client
- For the yesterday build only: also installs `mariadb-server` (co-located DB)
- PHP extensions: `pdo_mysql bcmath zip intl gd exif`
- Creates `public/uploads/` directory (gitignored, so not present in source)
- No Node or Composer in the final image
- Build arg `STARTUP_SCRIPT` selects the startup script (`startup.sh` for production, `preview-startup.sh` for previews including `restarters-dev`, `yesterday-startup.sh` for yesterday)

The build runs on Fly's remote builders (`fly deploy --remote-only`). No local Docker required.

---

## Runtime Processes

All processes are managed by supervisord (`docker/supervisord-fly.conf`). supervisord itself is PID 1 — the container stays alive as long as supervisord is running.

| Process | Command | Restarts |
|---|---|---|
| `nginx` | `nginx -g "daemon off;"` | automatic |
| `php-fpm` | `php-fpm --nodaemonize` | automatic |
| `cron` | `cron -f` | automatic |
| `queue-worker` | `php artisan queue:work database --sleep=3 --tries=3 --max-time=3600` | automatic |
| `sysstat` | sa1 collector (60s interval) | automatic |

nginx serves static files and proxies PHP requests to php-fpm via Unix socket (`/var/run/php-fpm.sock`). The Laravel scheduler runs under supervisord (`docker/scheduler.sh`, `php artisan schedule:work` as www-data) on the live app only; cron gives its jobs no environment.

The queue worker restarts automatically if it crashes (supervisord `autorestart=true`), but there is currently **no alerting** if it falls behind or fails silently. See [Monitoring](#monitoring) below.

---

## Startup (`/.fly/scripts/startup.sh`)

Runs as root before supervisord starts:

1. Creates `storage/` subdirectories, `bootstrap/cache`, and `public/uploads/` with correct ownership
2. Symlinks `storage/logs` and `storage/framework/cache` to the persistent `/var/log` volume (so they survive redeploys)
3. Computes the cookie-gate HMAC and writes nginx map files for the `BASIC_AUTH_ENABLED` gate
4. Runs `envsubst` to inject the Tigris bucket URL into the nginx config
5. Spawns a background subshell that:
   - Waits up to 60s for MySQL to be reachable
   - Runs `php artisan migrate --force`
   - Runs `translations:import`
   - Caches config, routes, and views
   - Restarts the queue worker
6. Immediately starts supervisord — the health check can pass while the DB setup runs in the background

---

## Configuration

Non-secret config lives in `fly.toml` (production) and `fly.preview.toml` (every preview, `restarters-dev` included). Secrets are stored in Fly's secret store and injected as environment variables at runtime.

```bash
flyctl secrets list --app restarters-dev   # see what's set
flyctl secrets set KEY=VALUE --app restarters-dev
flyctl secrets import --app restarters-dev < secrets.env
```

Secrets take precedence over `[env]` values in the toml file.

### Environment Isolation

Dev/staging apps must not reach real external services. `fly-migrate.sh --secrets` enforces this automatically:

**Shared secrets** (copied to any app): `APP_KEY`, `AWS_*` (Tigris), `SENTRY_LARAVEL_DSN`, `MAPBOX_TOKEN`, `GOOGLE_API_CONSOLE_KEY`, `CALENDAR_HASH`, `SUPPORT_EMAIL_ADDRESS`, `REPAIRDIRECTORY_URL`

**Production-only secrets** (only copied when `--app restarters`): all mail/Mailgun config, `DISCOURSE_*`, `WIKI_*`, `WP_XMLRPC_*`, `DRIP_*`, `GOOGLE_ANALYTICS_TRACKING_ID`, `GOOGLE_TAG_MANAGER_ID`, `SEND_COMMAND_LOGS_TO`

When `--secrets` runs against a non-production app it also **unsets** any production-only secrets that are already present, cleaning up any that were set by older script runs.

`fly.preview.toml` sets `MAIL_MAILER = "smtp"` pointing at the shared Mailpit instance (`restarters-dev-mail.internal:1025`). Emails land in Mailpit's inbox, not real inboxes. This is safe only while no `MAIL_MAILER` Fly secret overrides it — the isolation above guarantees that.

**Email in previews — Mailpit:** One shared Mailpit instance, `restarters-dev-mail`, serves `restarters-dev` and every PR preview; `fly.preview.toml` points SMTP at `restarters-dev-mail.internal:1025`. Mailpit's SMTP port is only reachable from other apps in the same Fly org via private 6PN networking — it is not publicly exposed. The web UI runs on port 8025.

```bash
# Deploy Mailpit for dev
flyctl deploy --config fly-mailpit.toml --remote-only

# Open the web UI
flyctl proxy 8025:8025 --app restarters-dev-mail
# then http://localhost:8025
```

Email sent from `restarters-dev` or any PR preview lands in the shared Mailpit inbox, not in real users' inboxes.

---

## File Storage (Tigris)

Uploaded files are stored in a shared Tigris S3-compatible bucket. All Fly apps read from the same bucket. Only production writes to it: preview apps (`restarters-dev`, `restarters-pr-*`) hold a read-only key and set `FILESYSTEM_DISK=local`, so their uploads stay on the machine's own disk (`public/uploads`) and go when it cold-boots. nginx proxies `/uploads/*` requests to the bucket; on a preview it first serves any file uploaded there (`/etc/nginx/uploads-local.conf`, written by `docker/preview-startup.sh`). The PHP app never serves these files.

- **Reads:** nginx → Tigris (30-day cache headers)
- **Writes:** Laravel S3 filesystem driver (`FILESYSTEM_DISK=s3`)
- **Secrets required:** `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET` (endpoint and region are set in the toml: `AWS_ENDPOINT = "https://fly.storage.tigris.dev"`, `AWS_DEFAULT_REGION = "auto"`)

---

## Deployment

### Manual

```bash
flyctl deploy --config fly.toml --remote-only        # deploy to production
```

This triggers a remote build on Fly's infrastructure and deploys with zero downtime (rolling replacement of machines).

`fly.preview.toml` is a template and cannot be deployed directly — its
placeholders must be substituted first. To deploy `restarters-dev` by hand,
run the same substitution CircleCI does:

```bash
sed -e "s|__APP_NAME__|restarters-dev|g" \
    -e "s|__APP_TITLE__|Restarters develop|g" \
    -e "s|__BASE_URL__|https://restarters-dev.fly.dev|g" \
    -e "s|__SENTRY_ENV__|dev|g" \
    fly.preview.toml > fly.develop.generated.toml
flyctl deploy --config fly.develop.generated.toml --app restarters-dev --remote-only --ha=false
```

Deploy from a clean git worktree: a dirty tree makes the build context huge
because `.dockerignore` is not honoured for untracked files.

### Automated (CircleCI)

Both environments auto-deploy via CircleCI (`.circleci/config.yml`):

- **`develop` branch** → tests pass → preview deploy to `restarters-dev` (the substitution above), then polls `/_preview_status` and fails the build unless the restore and the branch's migrations both succeed
- **`production` branch** → `flyctl deploy --app restarters --remote-only` → `restarters.net`

The `production` branch deploy runs without waiting for tests (it is triggered by a merge from `master`, which already passed CI). `FLY_API_TOKEN` is set in CircleCI project settings.

> **Important:** always merge `master → production` before deploying. Never deploy `develop` or `master` directly to the `restarters` app.

---

## Security Patches (PHP, nginx, Debian packages)

PHP, nginx and the OS packages are baked into the image at build time, and a
machine runs that image until the next deploy. There is no patching in place:
an `apt upgrade` over ssh is lost on the next restart. A security fix in any of
them reaches live only by rebuilding and redeploying.

The runtime stage builds `FROM php:8.2-fpm`. That tag moves: Docker republishes
it within a day or two of each PHP release, and for Debian security updates. A
rebuild with no code change therefore picks up the patched PHP.

### When to redeploy

- **A PHP 8.2 security release** (php.net, or advisories from Wordfence,
  Patchstack and the like). First check that Docker has republished the tag
  since the release:
  ```bash
  curl -s https://hub.docker.com/v2/repositories/library/php/tags/8.2-fpm | grep -o '"last_updated":"[^"]*"'
  ```
- **A high or critical nginx or Debian advisory.**
- **PHP 8.2 gets security fixes only until 31 December 2026.** After that the
  `FROM` lines in `Dockerfile.fly` have to move to a newer PHP; redeploying
  will no longer bring fixes.

### Redeploying production without a code change

Rebuild the commit that is already on `production`, either way:

1. **CircleCI:** open the restarters.net project, filter to branch
   `production`, open the latest pipeline and choose **Rerun workflow from
   start** (or **Trigger Pipeline** on branch `production`). The
   `deploy-fly-prod` job builds, deploys, then checks the site is serving.
2. **By hand**, from a clean checkout of `production`:
   ```bash
   git fetch origin
   git worktree add ../restarters-prod origin/production
   cd ../restarters-prod
   flyctl deploy --app restarters --remote-only
   ```

Don't merge anything into `production` just to force a deploy.

If the check below still shows the old version, the remote builder reused a
cached base layer. Deploy by hand again with `--no-cache` added.

The other apps built from `Dockerfile.fly` need the same treatment:

- `restarters-dev`: the next green `develop` build, or rerun the latest
  `develop` pipeline.
- `restarters-yesterday`: `flyctl deploy --config fly-yesterday.toml --remote-only`
- PR previews: the next push to the PR.

The WordPress site and the MediaWiki server are not on Fly. Their PHP is
patched on their own hosts.

### Checking what live is running

No login needed. PHP reports its version in a response header:

```bash
curl -sI https://restarters.net/login | grep -i x-powered-by   # e.g. x-powered-by: PHP/8.2.36
```

With flyctl (run `fly auth login` first, as a member of the Fly organisation):

```bash
fly releases --app restarters | head -3                  # newest release and its date
fly ssh console --app restarters --command "php -v"
fly ssh console --app restarters --command "nginx -v"
```

### Is a PHP bug reachable here?

Many advisories only bite in certain configurations. For PHP-FPM bugs, the
relevant fact is that nginx reaches PHP-FPM over a Unix socket with one
connection per request: no `fastcgi_keep_conn`, no upstream keepalive (see
`docker/nginx-fly.conf`). That is why CVE-2026-129289 (November 2026, FastCGI
connection reuse) could not be exploited here. Live still took that release for
the other fixes in it. To confirm on the running machine:

```bash
fly ssh console --app restarters --command "grep -rn fastcgi_keep_conn /etc/nginx"   # no output = off
```

---

## Previews

Operating guide and concrete setup record: `preview-environments.md` in this
folder. Technical design below.

Any PR can be deployed as a self-contained test site at
`https://restarters-pr-<N>.fly.dev`, running the PR's code against a copy of
the live database. `develop` gets exactly the same treatment permanently, at
`https://restarters-dev.fly.dev` — everything in this section applies to it too,
except that it deploys from CircleCI without a label or an approval (the code
is already merged and reviewed) and is never destroyed.

### Using it

1. Add the `preview` label to the PR (or run the **PR preview** workflow
   manually with the PR number). Every push to a labeled PR redeploys.
2. Each deploy waits for approval (GitHub Environment `preview`). **Before
   approving, glance at the PR's diff to `.github/workflows/`,
   `fly.preview.toml`, `Dockerfile.fly` and `docker/*.sh`** — the deploy runs the
   PR's own code with the preview credentials.
3. The workflow comments on the PR with the URL and the restore/migration
   result. The site is behind the usual cookie gate.

### Setting an environment variable on previews

Three places, depending on who should get the value:

- **Every preview, not secret** (feature flags, URLs that are fine in git):
  add it under `[env]` in `fly.pr.toml`. It lands on each preview's next
  deploy, so re-push or re-run the workflow for previews that already exist.
- **One preview only**: `flyctl secrets set KEY=value --app restarters-pr-<N>`.
  This restarts that machine (it re-restores the database) and the value
  survives later deploys of the same PR; it goes when the app is destroyed.
- **Every preview, secret or account-specific** (API keys, dashboard links
  that shouldn't be in the repo): add the line to the `FLY_PREVIEW_SECRETS`
  environment secret (`gh secret set FLY_PREVIEW_SECRETS --env preview <
  file`, see `fly.pr-secrets.example.env`). The workflow only imports it on
  a preview's **first** deploy, so previews that already exist need the
  per-app command above as well.

For example, the group and Fixometer reporting links (`GROUP_REPORTING_URL_EN`,
`GROUP_REPORTING_URL_FR`, `FIXOMETER_REPORTING_URL`) are unset on previews
until they're added one of these ways; without them the pages simply show no
reporting link.

### How it works

- The deploy builds the PR's **merge result** with its base branch (like CI
  tests), so a stale branch is previewed as it would actually land, and the
  code is never older than the schema in the restored backup. Conflicted PRs
  fail fast with "resolve conflicts first"; the PR comment notes how far the
  branch is behind. Pushing after a rebase redeploys with a fresh restore.
- Same image build as production (`Dockerfile.fly`), with an embedded local
  MariaDB (the `restarters-yesterday` pattern). `docker/preview-startup.sh`
  serves a static "warming up" page within seconds of boot, restores the
  most recent hourly production backup, truncates the restored `jobs` /
  `failed_jobs` tables (production's in-flight jobs must not run here), then
  runs `php artisan migrate --force` — so a PR's migrations are exercised
  against real data before merge. Progress is reported at
  `/_preview_status` (no auth, no PII).
- The machine **suspends** after ~5 min idle (whole-VM snapshot; MariaDB
  stays loaded) and resumes sub-second on the next request. If Fly discards
  the snapshot, the next visitor gets the warming page while the machine
  cold-boots and re-restores. This is why `fly.preview.toml` has no
  `swap_size_mb`: swap disables suspend.
- Cost: ~$0.09/hour only while someone is browsing; rootfs storage only
  (well under $1/month) while suspended; nothing once destroyed.
- A sweep (4x daily, and on manual dispatch with an empty PR number)
  destroys apps whose PR is closed or no longer labeled. Cleanup
  deliberately does **not** run on `pull_request` events: those execute the
  PR's modified workflow file, which must never reach the org token without
  approval. The sweep runs default-branch code via the `preview-cleanup`
  environment, which is restricted to the `develop` branch.

### Environment isolation

Previews hold **no production-capable credentials**:

- Fresh `APP_KEY` generated per app (never production's — that key can forge
  production session cookies).
- Read-only Tigris credentials. Uploads go to the machine's own disk
  (`FILESYSTEM_DISK=local`), never to the bucket; image *reads* fall back to
  the shared live bucket.
- Read-only Google Drive service account for the backup restore (the
  production backup SA can delete backups; that one never leaves production).
- `FEATURE__WIKI/DISCOURSE/WORDPRESS_INTEGRATION` all `false`; mail goes to
  the shared Mailpit (`restarters-dev-mail`).

### One-time setup

1. **Fly org token**: `fly tokens create org` → GitHub secret
   `FLY_ORG_TOKEN` in **both** the `preview` and `preview-cleanup`
   environments (not repo-level).
2. **GitHub environments**:
   - `preview` — required reviewers: the maintainers; holds `FLY_ORG_TOKEN`
     and `FLY_PREVIEW_SECRETS`.
   - `preview-cleanup` — no reviewers; deployment branches restricted to
     `develop` only; holds `FLY_ORG_TOKEN`.
3. **Repository variable** `FLY_ORG` = the Fly organisation slug.
4. **`FLY_PREVIEW_SECRETS`** (env-file format, one `KEY=value` per line) in
   the `preview` environment — start from the annotated template
   `fly.preview-secrets.example.env` in the repo root:
   - `BASIC_AUTH_PASSWORD` — a fresh value (the old committed one is public
     in git history; rotate, don't reuse)
   - `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_BUCKET` — a
     **read-only** Tigris access key for the shared bucket
   - `GDRIVE_BACKUP_FOLDER_ID`, `RCLONE_CONFIG_GDRIVE_TYPE=drive`,
     `RCLONE_CONFIG_GDRIVE_SCOPE=drive.readonly`,
     `RCLONE_CONFIG_GDRIVE_TEAM_DRIVE`,
     `RCLONE_CONFIG_GDRIVE_SERVICE_ACCOUNT_CREDENTIALS` — a **new** service
     account with only Viewer access to the backup folder
   - `MAPBOX_TOKEN`, `GOOGLE_API_CONSOLE_KEY` (optional: `SENTRY_LARAVEL_DSN`)
   - Never any production-only key (`MAIL_*`, `DISCOURSE_*`, `WIKI_*`,
     `WP_*`, `DRIP_*`, analytics).
5. **Label**: create the `preview` label on the repo.

Note: previews contain an unscrubbed copy of live data behind the cookie
gate — treat preview URLs and the gate password accordingly.

---

## Database Backups

A compressed MySQL dump is uploaded to Google Drive every hour by `docker/db-backup.sh`, scheduled in the production container's crontab (`0 * * * *`).

- **Destination:** Google Shared Drive folder ID `1jk-cibm1W4EewWO1GB_SfNF3hxnaKblf` (folder name can be renamed without breaking backups — the ID is used, not the name)
- **Retention:** 168 backups (7 days × 24 hours); older files are deleted automatically
- **Tool:** rclone with a Google service account (`rclone-restarters-backup@fixometer-1526501244792.iam.gserviceaccount.com`)
- **No table locking:** `--single-transaction --lock-tables=false` on mysqldump

Relevant secrets on the `restarters` app:

| Secret | Purpose |
|---|---|
| `GDRIVE_BACKUP_FOLDER_ID` | Target folder ID in Google Drive |
| `RCLONE_CONFIG_GDRIVE_TYPE` | `drive` |
| `RCLONE_CONFIG_GDRIVE_SCOPE` | `drive` |
| `RCLONE_CONFIG_GDRIVE_TEAM_DRIVE` | Shared Drive ID (`0AGkqkEd84IsuUk9PVA`) |
| `RCLONE_CONFIG_GDRIVE_SERVICE_ACCOUNT_CREDENTIALS` | Full service account JSON |

To trigger a manual backup:
```bash
flyctl ssh console --app restarters --command "/usr/local/bin/db-backup.sh"
flyctl ssh console --app restarters --command "tail -20 /var/log/db-backup.log"
```

---

## Yesterday System (`restarters-yesterday`)

A self-contained historical snapshot of the production database, accessible at `yesterday.restarters.net`. Used for looking up past state and verifying backups are restorable.

### How it works

On every cold start, `docker/yesterday-startup.sh`:
1. Starts a local MariaDB server (co-located in the container — no separate DB app)
2. Finds the most appropriate backup from Google Drive (prefers yesterday's 3am UTC snapshot; falls back to any yesterday backup, then the oldest available)
3. Downloads and restores it into the local MariaDB (~2 min total)
4. Supervisord starts immediately so the health check passes during the restore; the app shows DB errors for ~2 minutes until the restore completes

The site shows an amber banner: **"Historical snapshot — data as of {timestamp} UTC"** with a link back to the live site.

### Auth

Password-protected via cookie gate (same mechanism as `BASIC_AUTH_ENABLED` on dev). Password: **`yesterday`**. No username required — enter the password on the login page.

Emails are disabled (`MAIL_MAILER=log`) to prevent accidental sends from the historical view.

### Daily refresh

At 5am UTC, a cron job on the production machine calls the Fly Machines API to restart `restarters-yesterday`. On restart, `yesterday-startup.sh` re-runs and restores the closest backup to 3am UTC from that day. Requires `FLY_YESTERDAY_RESTART_TOKEN` secret on the production app.

### Deploying

```bash
flyctl deploy --config fly-yesterday.toml --remote-only
```

The `STARTUP_SCRIPT=yesterday-startup.sh` build arg causes the Dockerfile to install MariaDB server and use the yesterday startup script.

### Secrets

All secrets are copied from the production app except DB credentials (which are local and set in `fly-yesterday.toml` directly). Copy/refresh secrets with:

```bash
# List production secrets
flyctl secrets list --app restarters

# SSH into production to read values, then set on yesterday:
flyctl secrets set --app restarters-yesterday KEY=VALUE ...
```

---

## Monitoring

### App health

Fly's built-in health check polls `GET /robots.txt` (every 15s in `fly.toml`, every 30s in `fly.preview.toml`). A machine is replaced if the check fails repeatedly. This covers the case where nginx or php-fpm has died.

**TODO:** Set up an external uptime monitor (e.g. Better Uptime, UptimeRobot) that alerts on HTTP failures from outside Fly's network.

### Queue worker

supervisord automatically restarts the queue worker if the process exits. However, it does not alert if:
- Jobs are piling up (worker running but slow/stuck)
- Jobs are consistently failing (going to the `failed_jobs` table)

**TODO:** Add monitoring for the queue. Options:
- A scheduled artisan command that checks `failed_jobs` count and `jobs` queue depth, and sends an alert if either exceeds a threshold
- Horizon (Laravel's queue dashboard) — adds visibility but is heavier
- A simple cron check: `php artisan queue:monitor database:10` (built into Laravel — sends a notification if queue depth exceeds threshold)

The simplest path: add `php artisan queue:monitor database:10` to the scheduler in `app/Providers/ScheduleServiceProvider.php`, which will fire a `QueueBusy` event that can be routed to a Slack notification or email.

---

## Logs

All processes log to stdout/stderr, which Fly captures:

```bash
flyctl logs --app restarters-dev          # live tail
flyctl logs --app restarters-dev --no-tail  # recent output
```

Laravel application logs (`LOG_CHANNEL=daily`) write to `/var/log/laravel/` on the persistent volume, surviving redeploys.

Nginx access/error logs write to `/var/log/nginx/` on the same volume.

---

## Database Access

The MySQL DB is not publicly accessible. To connect:

```bash
flyctl proxy 13306:3306 --app restarters-db   # open tunnel in one terminal
mysql -h 127.0.0.1 -P 13306 -u restarters -p restarters  # connect in another
```

phpMyAdmin (not publicly exposed):

```bash
flyctl machine start --app restarters-pma
flyctl proxy 8080:80 --app restarters-pma
# open http://localhost:8080 in browser
# Host: restarters-db.internal, user/pass from fly secrets
flyctl machine stop --app restarters-pma  # stop when done
```

---

## Common Operations

```bash
# Run an artisan command
flyctl ssh console --app restarters-dev --command "php /var/www/artisan migrate:status"

# Open a shell
flyctl ssh console --app restarters-dev

# Check process status
flyctl ssh console --app restarters-dev --command "supervisorctl status"

# Restart the queue worker
flyctl ssh console --app restarters-dev --command "supervisorctl restart queue-worker"

# Check failed jobs
flyctl ssh console --app restarters-dev --command "php /var/www/artisan queue:failed"

# Retry all failed jobs
flyctl ssh console --app restarters-dev --command "php /var/www/artisan queue:retry all"

# Check app status and machine health
flyctl status --app restarters-dev

# Scale VM size
flyctl scale vm shared-cpu-2x --app restarters-dev
flyctl scale memory 2048 --app restarters-dev
```
