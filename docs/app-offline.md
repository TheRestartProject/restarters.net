# Working without signal in the Android app

This page is for maintainers. It explains how the app keeps working when the
phone has no signal, and how to test that. The code is in `client/app/offline/`.

## The idea

A host at a repair event may have no signal in the hall. The app keeps
what they were last looking at, lets them record, edit and delete repair items
and add photos, and sends all of it once the signal returns. The website does
not do any of this: with the layer off, every caller sees `null` from
`getOffline()` (`runtime.js`) and behaves exactly as the website always has.
It does not pay for it either: the plugin imports the layer only when the
switch is on, and the status bar, sheet and sign-out dialog are loaded lazily
(`defineAsyncComponent`) and rendered only when the store says the layer is on
or unavailable, so they are not in the first download.

## What is kept on the phone, and where

Everything lives in one IndexedDB database (`storage.js`), in five stores:

| Store          | Holds                                                                         |
|----------------|-------------------------------------------------------------------------------|
| `cache`        | Copies of read answers (groups, events, lists, lookups), keyed by request     |
| `eventDevices` | The item list of each event, with items made on the phone merged in           |
| `outbox`       | The waiting list: one entry per unsent change                                 |
| `photos`       | The picture files waiting to be uploaded, shrunk to fit the server's limit    |
| `kv`           | Small values: the signed-in person's saved session, the saved-ahead record    |

The memory adapter in `storage.js` is for tests only. It is never a fallback in
the app, because a waiting list in memory would be lost with the process.

The store holds the sign-in token and other people's names, so
`data_extraction_rules.xml` and the manifest exclude it from Android backups
and device transfers. Release builds are not debuggable.

## Module map

`plugins/offline.client.ts` builds everything once and registers it with
`setOffline()`. Everything else asks `getOffline()`.

- `runtime.js`: the holder, and `resolveOfflineMode()` (see "The switch").
- `storage.js`: the IndexedDB and memory adapters.
- `apiCache.js`: remembers read answers and serves them when there is no answer.
- `sessionCache.js`, `sessionBoot.js`: remember who is signed in, and decide
  who is signed in at start-up (see "Signing in").
- `deviceOutbox.js`: records changes on the waiting list and overlays them on
  what the pages read, so an unsent item shows up in lists straight away.
- `deviceRows.js`: shapes items made on the phone like items from the server.
- `photos.js`: shrinks picked pictures and keeps them until they are sent.
- `sync.js`: the only module that sends waiting changes.
- `prefetch.js`: saves pages ahead.
- `connectivity.js`: decides whether the app is online.
- `deviceApi.js`: the item API the pages call; it writes to the waiting list.
- `errors.js`: reads a failed request and says what it means for waiting work.
- `index.js`: wires the above together.

## Sending: the rules

`sync.js` sends one request at a time, in the order the changes were made. An
item's own changes wait behind each other; other items carry on. Nothing leaves
the waiting list until the server has answered for it, so a lost reply only
ever means "send the same thing again". A lock (`restarters-sync`) stops two
tabs sending together. A timer retries every 30
seconds, but only while the app is online and something can be sent (or the
session is still waiting for confirmation). While `connectivity.online` is
false no pass starts, from the timer or a save ("Send now" probes first, see below): a send that
cannot get an answer would only mark the item as possibly on the server, which
stops a later edit being folded into the waiting create and a delete simply
dropping it, and on a weak signal costs up to the 20 second timeout each. An
item added with no signal therefore stays never-sent until the signal returns.
Offline, the probe schedule in `connectivity.js` finds the signal again, and
when it flips to online the sender is started at once. A pass in progress stops
when the signal goes. "Send now" probes at once and waits for the result before
deciding there is nothing to send. A probe that has failed three times in a row
is not trusted for ever (the endpoint may be answering wrongly, or the link too
slow for it): the sender then makes one real attempt every five minutes, and
any answer it gets puts the app back online.

A list the server sent (the item list of an event, saved so it can be shown
with no signal) is saved under the person who was signed in when the request
went out. If someone else has signed in by the time the answer arrives, it is
dropped (`deviceApi.js`, and the sender's refresh after a pass). The read cache
(`apiCache.js`) does the same.

A photo removal whose upload reply was lost finds the photo in the item's
fresh list by its `client_uuid` (each image in a device's `images` carries
`client_uuid`, null when it has none) and deletes it by its `idxref`; when it
is not there the removal completes quietly. Until then the item shows without
the photo, whether the removal names it by `idxref` or by `client_uuid`.

What each outcome means (`errors.js`, `classify`):

| Answer                      | What happens                                                        |
|-----------------------------|---------------------------------------------------------------------|
| No answer, or a 2xx with a body of the wrong shape (a captive portal) | Stop sending; try again later; keep everything |
| 401                         | Stop; the person must sign in again; keep everything               |
| 403 `consent_required`      | Stop; the person must give consent; keep everything                |
| Other 403                   | That change is marked refused (no permission); others carry on     |
| 404                         | A delete is treated as done. A create or edit is refused (event or item gone) |
| 409, 425                    | Try again later                                                    |
| 429                         | Pause all sending for a minute                                     |
| 408, 5xx                    | Back off (5 seconds, growing to 5 minutes); after 5 refusals the change is marked failed |
| Other 4xx (such as 422)     | Refused. A photo gets one fresh upload first                       |

Refused and failed changes stay on the phone and are shown to the person; they
are never dropped silently. A refused item holds back its own edits and photos,
which need it to exist, and discarding it discards them. A refused edit or photo
holds nothing back and is discarded alone.

A reply in plain text or HTML is never the API's: `BaseAPI` treats it as no
answer for every request while the layer is on, so a hotspot's sign-in page
neither counts as being online nor signs anybody out.

## The server's `client_uuid` contract

The phone makes a UUID for each new item and each new photo. The server uses it
to recognise a repeat (`DeviceController`):

- Create item (`createDevicev2`): `client_uuid` is optional and must be a UUID.
  When it is sent, the event is checked and permission is checked, and if a
  device with that UUID already exists the stored device is returned with 200,
  whatever else the body says (the first attempt was accepted, so rules that
  have changed since must not reject the repeat). The same UUID for another
  event is a 422 on `client_uuid`.
- Attach photo (`uploadImagev2`): the file is first uploaded through tus, then
  attached by `upload_key`. With a `client_uuid`, a repeat for the same device
  answers as the first time and adds no second photo; for another device it is
  a 422. A repeat needs no `upload_key`, because the upload was consumed.
- Both columns have a unique index, so two sends racing each other cannot both
  win; the loser re-reads and answers as a repeat.
- `php artisan tus:purge` removes tus uploads that were never attached, so a
  photo uploaded but not attached before a lost reply does not stay forever.

Deleting and editing are already safe to repeat.

## Saved ahead

`prefetch.js` saves what a host is likely to need: for up to 15 groups and 30
events (the person's own, from 30 days ago onwards, the nearest to today
first), the group page, event page and item form lookups. It makes exactly the
calls the pages make, because the read cache is keyed by request; if a page
changes its call, change the matching line in `prefetch.js` too. It runs a
short time after start-up, spaces its calls out, pauses on a 429, stops when
offline or signed out, and runs again at most daily (or after ten minutes if
the person has just opened the app).

A group or an event counts as saved only when every one of its calls was
answered. A run can finish with one missing (a call that got no answer, or
that the server refused). The run reports how many it wanted, and the sheet
then says "1 of 2 groups" with "Some could not be saved" under it, so a host
about to lose signal can see it; the person is told once, and the first
"saved on this phone" message waits for a run in which everything was saved. The next run, or "Refresh my
events", fetches what is still missing.

## How connectivity is decided

On a phone `navigator.onLine` stays true in airplane mode, so it is not used
for the decision. `connectivity.js` treats any HTTP answer as online. A request
with no answer starts a probe, and only a failed probe flips the app to offline;
probes retry after 15, 30 and then 60 seconds. Operating system signals and
app lifecycle events only trigger a probe (debounced); they never decide.

## Signing in

Only a definite "you are not signed in" answer signs a person out. With no
answer, `sessionBoot.js` keeps the saved token and the saved session, so the
app starts signed in with no signal and the route guard lets them in. Signing
out with unsent items asks first (`signOutFlow.js`): send them, stay, or sign
out anyway, which keeps the unsent items on the phone for the same person.

## What the person is told

The status bar under the navbar says what is waiting or not sent for as long
as that is so, and opens the sheet. It sits one level below the navbar so the
navbar's menus open over it. With signal and nothing waiting there is no bar,
so the account menu has "Saved on this phone" as well (only when the layer is
on): that is how a host checks what is saved, and refreshes it, before going
somewhere with no signal. Whether the sheet is open is kept in the store
(`sheetOpen`), since both open it.

Three short messages come from the layer itself: "Saved on this phone. N
items waiting to send." when a change is kept; one the first time a person's
groups and events have all been saved; and one, once per sign-in, when a save
ends with something missing, which says to open "Saved on this phone" from
the menu. They hide by themselves (six seconds, ten for the last, `MESSAGE_MS`
and `LONG_MESSAGE_MS` in `index.js`), because the bar and the sheet go on
saying the same thing. Every other message in the client stays until it is
closed. In the app, messages are shown above the tab bar at the bottom of a
phone screen (`ToastContainer.vue`, when `isApp` is set), so one that stays
does not cover the tabs. The
sign-out question and the "remove from this phone" question open with focus
on their heading, not on a button: in the classic look a main button that is
given focus loses its words (white on white).

## The switch

`runtimeConfig.public.offline` (`nuxt.config.ts`) comes from
`NUXT_PUBLIC_OFFLINE`:

- `on`: always on. The app build sets this (`NUXT_PUBLIC_IS_APP=true` defaults to it).
- `optin`: on only if the browser has `localStorage.restarters_offline = '1'`.
- `off` (the default for the website): never on.

To try it in a browser: build or run with `NUXT_PUBLIC_OFFLINE=optin`, open the
site, run `localStorage.setItem('restarters_offline', '1')` in the console and
reload. Then use the devtools Network tab's offline setting. Because the
website's own `navigator.onLine` is not what is used, the first failed request
starts a probe; expect a few seconds before the status banner changes.

### What the website pays for it

Nothing runs on the website unless the switch is on, but some of the code is
downloaded. Measured on a production build, against the commit before this
work and the looks:

- The first script every visitor loads grew by about 9 KB compressed (204 KB
  to 213 KB). It holds the wiring every page passes through: the stores, the
  request layer, the session start-up and the look code.
- The item pages carry the photo buttons and the "waiting to send" mark, and
  the navbar carries the few lines that decide whether to ask before signing
  out (`signOutFlow.js`), because website components import those directly.
  The sign-out question itself is a file of its own, loaded only when it is
  needed.
- The rest of the layer is in files of its own: the waiting list, the sender,
  storage, the status bar, the sheet and the phone plugins, about 70 KB. The
  page would normally ask the browser to fetch those in idle time.
  `scripts/prefetch-hints.mjs`, called from the `build:manifest` hook in
  `nuxt.config.ts`, takes that hint off them and off anything reached only
  through them, so a website visitor does not download them. In the app they
  are already on the phone.

## Testing on an emulator

1. `task android:build` from the repository root (needs JDK 21 and an Android
   SDK, or runs itself in Docker). The result is `dist-android/restarters-debug.apk`.
2. `adb install -r dist-android/restarters-debug.apk`, sign in while online and
   open a group and an event so something is saved.
3. Turn on airplane mode. Cold-start the app: it stays signed in and opens the
   saved pages. Record an item, edit one, delete one and add a photo.
4. Turn airplane mode off. Each change is sent once. To test a lost reply, cut
   the connection just after a send starts; the repeat must not duplicate.
5. Debug builds can be inspected at `chrome://inspect`.

## Tests

- Client: from `client/`, `npx vitest run tests/offline tests/components/offline`.
  IndexedDB comes from `fake-indexeddb/auto`; most tests use `createMemoryStorage`
  from `storage.js`. `tests/offline/syncHarness.js` and `outboxHarness.js` build
  a sending engine against a scripted server.
- Server: `tests/Feature/Devices/APIv2DeviceRepeatSafeTest.php` covers the
  `client_uuid` contract; `php artisan specs:extract --check` must pass.

## Accepted limits

- Only items and their photos are kept for sending. Events, groups and
  profiles can be read without signal but not changed.
- Saved pages are only the ones prefetched or already visited, and may be
  out of date.
- A photo is shrunk to under 1.9 MB; an item can have at most 5 photos in
  total, those on the site and those waiting counted together; and the phone
  keeps at most about 300 MB of waiting photos and needs 50 MB free.
- If the phone's browser storage is cleared, unsent items are lost.
- Two people on one phone: waiting items belong to the person who made them
  and are not shown to, or sent as, someone else.
