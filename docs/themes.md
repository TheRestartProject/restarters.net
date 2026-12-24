# Looks and colours

The Nuxt client has two looks, and a group or a network can give the pages its own accent and highlight colours. This page is for the people who maintain that: how it works, how to add to it, and what it does not reach.

## What a look is

A look is a complete set of values for every `--rs-*` custom property (colours, type, corners, shadows), plus a few rules in a stylesheet for what a value cannot say.

- **classic** is the original zine look: hard offset shadows, square corners, dashed rules, capitals on buttons. It is the default, and it is what the page shows when nothing says otherwise.
- **modern** is calmer: rounded controls, no offset shadows, sentence-case buttons. It uses the same brand colours.

The page is in the modern look when `<html>` carries `data-rs-theme="modern"`. No attribute means classic. Which look applies is decided in this order, by `client/app/utils/effectiveTheme.js`:

1. The person's choice on this device: Profile & preferences > Appearance (`components/profile/AppearanceTab.vue`) offers "Follow the site", "Classic" and "Modern". The choice is stored in `localStorage` (`restarters_theme`) and is never sent to the server. "Follow the site" removes it.
2. The look the site starts in: a network's `preset` (see below).
3. Classic.

`plugins/theme.client.ts` keeps `<html>` in step with the theme store (`stores/theme.js`). A short script in the page head (`utils/themeBootScript.js`) does the same from what the last visit left in `localStorage`, before the app mounts, so the page does not open in classic and then switch.

## Tokens: by role, never by value

Every colour, and every value that differs between the looks, is a custom property declared once in the `:root` block of `client/app/assets/css/_tokens.scss`, with its classic value. A component or partial reads it with `var(--rs-...)` and never writes a colour of its own.

Tokens are named by **role**. One colour can mean several things (white is a surface, or text on a dark fill; `#222` is text, an outline, or a dark fill), and a look may change one meaning and not another. Choose the token for what the thing is for, not for the value you see today. `client/scripts/theme-proof/TOKEN-MAP.md` lists the roles and where each is used.

Two pairs matter for text: a pale background always travels with the text colour that reads on it. The danger colour is for text on white; on a pale red surface use the not-sent pair.

### Adding a token

1. Declare it in `_tokens.scss` with its classic value, in the group it belongs to, with a comment saying what it is for. A property declared anywhere else fails `tests/theme/tokens-defined.spec.js`.
2. Give it a value in the first block of `_theme-modern.scss`. For a text and background pair, check both pairs reach 4.5:1 and add them to `tests/theme/modern-look.spec.js`.
3. Add a line to "Tokens added after the conversion" in `TOKEN-MAP.md`.

### Styling a new component

Use tokens only: `color: var(--rs-ink)`, `border: 1px solid var(--rs-edge)`, `background: var(--rs-paper)`. A colour literal in a component or partial fails `tests/theme/no-new-literals.spec.js`; `npm run theme:allowlist` rewrites the list of literals that remain from the older code, and it should only ever get shorter. Do not write a fallback inside `var()`: the token always exists. If no token has the role you need, add one. Keep every touch target at least 44 px.

Three things in the classic stylesheet catch out a new screen, and all three were found on a phone, not in a test:

- A main button (`.btn-primary`) that is given focus by script, with no pointer over it, turns white on white, so its words are lost. A dialog must not open with focus on a main button: send focus to its heading (`SignOutDialog.vue` does).
- A check row (`.form-check`) floats its box and has no left padding, so a label too long for one line drops under the box. Make the row a grid or a flex row (`AppearanceTab.vue`, `LookCard.vue`).
- The ring of a radio or checkbox that is not picked is a very pale grey. Give it `border-color: var(--rs-muted)` where the choice matters.

## The modern look

The modern look is one file, `client/app/assets/css/_theme-modern.scss`, with two rules:

- Token values are set only in its first block, `html[data-rs-theme='modern'] { ... }`. A colour a group may override (accent, highlight, link) is never written as a literal inside a rule, or the group's colours could not reach it.
- Every other selector starts with `html[data-rs-theme='modern']`. Use it for what a token cannot say: button states, focus, corners of panels, tabs, the phone bottom bar. Where classic uses `!important`, the replacing rule does too.

`tests/theme/modern-look.spec.js` pins both rules, requires that only existing tokens are set, and checks that the text pairs the look relies on reach 4.5:1 (the brand teal, used for marks only, 3:1).

The saved-work status pairs (text on background), contrast ratio:

| Pair | Classic | Modern |
| --- | --- | --- |
| waiting | `#222` on `#ffefb8`: 13.9 | `#122b31` on `#fff0cc`: 13.1 |
| not sent | `#9b1c1c` on `#fbd9d5`: 6.2 | `#b42318` on `#fdeceb`: 5.8 |
| all sent | `#222` on `#d6efd8`: 13.0 | `#14633f` on `#e6f5ee`: 6.5 |
| no signal | `#222` on `#e4e7ea`: 12.8 | `#122b31` on `#e3e9e8`: 12.1 |

## Colours for a group or a network

A group can set an **accent** (the teal: fills, marks, focus) and a **highlight** (the amber). A network can set the same two, and in addition:

- `preset`: the look its site starts in (`classic` or `modern`);
- `logo`: show its uploaded logo instead of the Restarters wordmark (only once a logo is uploaded);
- `groups`: set to false to switch its groups' own colours off.

Colours are stored in a `theme` JSON column on `groups` and `networks`. Who may set them:

- a group's colours: an Administrator, a host of the group, or a coordinator of one of its networks (`GroupController::updateGroupThemev2`, `PATCH /api/v2/groups/{id}/theme`);
- a network's: an Administrator or a coordinator of that network (`NetworkController::updateThemev2`, `PATCH /api/v2/networks/{id}/theme`).

Both take JSON; a null value removes a setting; any other key is refused, because the values end up in CSS. `app/Services/ThemeSettings.php` validates. A colour is `#rrggbb`; an accent needs a contrast of at least 3:1 with white, a highlight at least 1.25:1 (it only has to be told apart from white). The client applies the same rules from `client/app/utils/themeColours.js`; both are tested against `client/tests/fixtures/theme-colours.json`. The editing form is `components/theme/LookCard.vue`, with a live sample in both looks.

### How the client makes the colours readable

`deriveTheme()` in `themeColours.js` turns the one or two colours into every derived `--rs-*` property, as plain hex and comma-separated channels. The link colour is the accent darkened in 6% steps until it reaches 4.5:1 on the page and paper of both looks; hover is one step further. The soft, wash, edge and deep variants are mixes of the accent with paper or ink, and text on a fill is white or the ink, whichever reads better; the soft accent is lighter than the accent, so it has a text colour of its own (`--rs-accent-soft-on`). The highlight gets its wash and tint the same way. In the modern look the hard accent shadows and the focus ring are left out, because modern draws those itself.

The derived properties are set inline on `<html>`, together with `data-rs-custom`, only while custom colours apply; they win over the stylesheet. No token such as the status pairs is derived: they stay as the look defines them.

### Where they apply

- **A group's colours** apply on that group's own pages: the group page and its edit page, and the event pages of that group (view, edit, create, duplicate). Those pages call `composables/useGroupTheme.js`, which sets the group theme in the store while the page is open and clears it on leaving.
- **The site's colours** apply everywhere. They come from the session (`site.theme`, `site.logo`): the network whose site the browser is on, from the request's `Origin` header, else its host. The last site seen is kept in `localStorage` (`restarters_site_theme`, with the colour maths already done) for the first-paint script. That script applies only the site's colours, after checking every name and value against the shapes the maths produces; a group's are set by the app once its page is open.
- A group's colour beats the site's colour for the same property, unless the network has `groups` set to false. The person's look choice does not affect which colours apply, only how they are drawn.
- **Requests from the app's own origin** (`https://localhost`, `http://localhost`, `capacitor://localhost`, listed in `Network::APP_ORIGINS`) are not on any network's site. For them the site is the signed-in person's network (the one whose site they last used in a browser, or registered through), or Restarters when signed out or unset, and they never change that network (`Network::forSession`). A dev server such as `http://localhost:8004` is a web origin and is not in the list. Signing out in the app drops the site's colours and logo, and their saved copy, at once (`stores/auth.js`, when `isApp` is set), so the next person on the phone does not start in the last person's network look; that includes a sign-in found to have run out when the app starts. On the web they stay, because there the site is the address.

## What does not follow a theme

- Artwork loaded as images: the doodles, tape and other SVG or PNG files used as `<img>` or CSS images.
- The canvas share images (events and group statistics), which draw with fixed colours.
- Map tiles and pins on the groups map.
- The palettes of third-party widgets: Uppy, Quill and the date picker (only the parts the stylesheet overrides follow).
- The Android icon and splash screen, generated from `client/assets/`.
- Emails, and the wiki.

## Proving a refactor changed nothing

`client/scripts/theme-proof/` holds tools that compare the classic look with an earlier commit: per file, the whole built stylesheet, and screenshots. They are for refactors, not for restyling: pick the commit before the refactor as the base (`THEME_PROOF_BASE=<commit> npm run theme:check`) and see `client/scripts/theme-proof/README.md`. The guards in `client/tests/theme` always run with the rest of the client tests.
