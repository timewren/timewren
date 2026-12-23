# TimeWren Browser Extension

Track time without leaving the browser. Start and stop a timer, add time entries and see the status of your prepaid hour packages ("klippekort"). Works with TimeWren Cloud and with your own self-hosted server.

Licensed under the [MIT License](LICENSE). The rest of the TimeWren monorepo is AGPL-3.0, see the root `LICENSE`.

## Error reporting

With `VITE_SENTRY_DSN` set and reporting permitted, the release uses the manifest version. Transport failures leave a local breadcrumb with the procedure, method and failure kind. The offline queue and user messages still work. Expected prepaid rejections stay in the UI. HTTP errors are grouped by method, procedure, kind and status across builds.

## Features

- Timer with start, pause and stop
- Quick time entry with project and client pickers
- Prepaid hour package status
- Overview page (calendar, widgets, prepaid cards, history), opened from the popup. On new tabs: Firefox has an opt-in setting; Chrome gets a separate companion extension, TimeTrack Ny fane, which is not published yet
- Sync with the TimeWren web app
- Keyboard shortcuts: Alt+Shift+T opens the popup, Alt+Shift+S toggles the timer
- Interface languages: Danish, English, German and Spanish

## New tab and overview

Neither build overrides the browser's new tab (`chrome_url_overrides`). Chrome
treats an extension that overrides the new tab as a new tab takeover: when
users chose to get their new tab back in Chrome's prompt, Chrome disabled the
whole extension, and re-enabling it brought the override back. Until 2.8.1 the
extension did override it, with a setting to turn it off; 2.9.0 removed the
override, that setting, the fallback search page and the `search` permission.

The overview (calendar, dashboard widgets, prepaid cards and history) is an
ordinary extension page, `newtab.html` (the name is historical; the code lives
in `src/newtab/`). The **Overview** button (**Oversigt** in Danish) in the
popup header opens it with `chrome.tabs.create`, which needs no permission.

In the overview settings, **Default tab** selects Calendar (the default),
Dashboard, Packages or History for the next time the overview opens. Changing
this preference leaves the current view and browser new-tab behaviour intact.

Showing the overview on new tabs differs by browser, because the Chrome Web
Store policy says "overriding the Chrome New Tab Page through any means other
than the URL Overrides API is not permitted", while Mozilla allows an opt-in.

| | Chrome build (`dist/`) | Firefox build (`dist-firefox/`) |
| --- | --- | --- |
| New tab | Never touched. No redirect code, no `tabs` permission, no toggle. | Opt-in **Use TimeTrack as new tab**, off by default. |
| Settings | Nothing about new tabs until the companion is published (then a note with a link to it). | The toggle. |
| How | The companion extension **TimeTrack Ny fane** (below), not published yet. | A background redirect, optional `tabs` permission. |

### Chrome: the companion extension

The URL Overrides API (`chrome_url_overrides.newtab`) is only allowed for an
extension whose single purpose is the new tab, so the new tab lives in a second,
separate extension: **TimeTrack Ny fane** (**TimeTrack New Tab**), in
[`companion-newtab/`](companion-newtab/README.md). It has no permissions, no
background and no network calls. Its page puts the main extension's overview
(`newtab.html`) in a full-size frame. The frame has the main extension's own
origin, so it uses the main extension's storage and login: there is no second
sign-in, and the companion cannot read the token. The main extension will allow
this for the companion only (`web_accessible_resources` with `extension_ids` in
`manifest.json`). If the main extension is missing, turned off or too old to
allow it, the companion page shows a short message with a link to it.

**Status: not coupled yet.** The companion has no id in the Chrome Web Store, so
2.9.1 ships without the `web_accessible_resources` entry, and the Chrome
settings say nothing about new tabs (`NEWTAB_COMPANION_AVAILABLE` is `false` in
`src/lib/newtab-companion.ts`). The development id of the companion
(`scripts/dev-ids.mjs`) must never be in what is published: `test:build` and
`npm run check:release-ids` (run by `extension-publish.yml` before anything is
built or uploaded) fail if it is. 2.9.2 adds the store id, and the companion is
submitted after that; [RELEASE.md](RELEASE.md) has the order and what to change
when the companion is published (the entry, the key, the note and its link).

The companion's id comes from the `key` in its manifest
(`scripts/extension-id.mjs`), and `test:build` fails if `manifest.json` allows a
different id.

### Firefox: opt-in redirect

**Use TimeTrack as new tab** (**Brug TimeTrack som ny fane**) is an opt-in
setting, off by default, in the popup settings and in the overview's settings
dialog. Users who had the 2.8.1 setting on start with it off, since it is a new
key (`useAsNewTab`), and the legacy `newTabEnabled` key is removed from storage
when the settings load and when the extension updates
(`src/lib/legacy-settings.ts`).

The redirect code is only in the Firefox build: `background/index.ts` calls
`registerNewTabRedirect()` under `import.meta.env.MODE === "firefox"`, and the
settings pick the toggle or the companion note the same way. `npm run test:build`
fails if the Chrome build has `chrome_url_overrides`, a `tabs` permission or any
of the redirect code, or if the Firefox build lacks the opt-in.

- Turning it on asks for the optional `tabs` permission
  (`optional_permissions`), which is needed to read the address of a new tab.
  Users who never opt in get no permission prompt, also not on update. The
  request runs straight from the click (browsers require a user gesture), and
  the setting is saved only after the user has granted it. If the popup closes
  while the browser asks, the background saves the setting when the permission
  arrives, and turns it off when the permission is taken back. Turning it off
  removes the permission.
- The setting counts as on only when both the setting and the permission are
  there. The background (`src/background/newtabRedirect.ts`) keeps both in
  memory, reloads them on `storage.onChanged`, `permissions.onAdded` and
  `onRemoved`, and when the event page starts again. Its listeners are
  registered synchronously when the background loads, so a page woken by
  `tabs.onCreated` gets the event.
- `tabs.onCreated` reads `tab.pendingUrl || tab.url`. If it is exactly the
  browser's own new tab page, the tab is sent to the overview with
  `chrome.tabs.update`. If the address is not known yet (empty or
  `about:blank`), the first loading `tabs.onUpdated` for that tab decides; only
  tabs seen in `onCreated` are considered, so reloads of tabs that were already
  open are never touched. Tabs opened from links have their own address and are
  ignored. Private (incognito) tabs are never touched: an extension page cannot
  show in a private window when the extension shares its state with normal
  windows.
- The rules are one pure function, `newTabDecision` in
  `src/lib/newtab-redirect.ts`, with the list of new tab addresses: Firefox
  (`about:newtab`, `about:home`), and the Chromium browsers' addresses for tests
  (Chrome `chrome://newtab/` and `chrome://new-tab-page/`, Edge, Vivaldi, Brave,
  Opera). The overview itself never matches, so it cannot loop.
- Trade-offs: the browser's own new tab shows briefly before the overview, and
  the address bar shows the overview's address instead of staying empty.

### Browser test

`npm run build:all && node scripts/verify-newtab.mjs [screenshot-dir]`
(Playwright comes from the repo root) loads the builds in a real Chromium and
checks three things:

1. **Chrome build alone:** the manifest has no `chrome_url_overrides` and no
   `tabs` permission at runtime; a new tab stays the browser's own, also with
   `useAsNewTab: true` forced into storage; a tab with another address is not
   touched; the overview loads as an ordinary page; the popup's **Oversigt**
   button opens it; the settings have no toggle (and, while the companion is
   unpublished, no note about it; the test follows `NEWTAB_COMPANION_AVAILABLE`);
   the manifest has no `web_accessible_resources` and no development id; the
   legacy `newTabEnabled` key is removed from storage.
2. **Chrome build and the companion:** 2.9.1 has no
   `web_accessible_resources` entry for the companion, so the test puts the
   entry (with the companion's development id) into a temporary copy of the
   built manifest, the same way the Firefox copy gets `tabs`. Then a new tab is
   the companion's page with the overview in a frame from the main extension;
   when the main extension is logged in, the frame shows the signed-in overview
   without a second login; the frame runs as the main extension (its id, its
   storage) while the companion page has no storage and no permissions; with the
   main extension missing, or not allowing the companion (as 2.9.1, or with
   another id), the companion shows its message instead.
3. **Firefox build:** loaded in Chromium with a Chrome-style manifest (Firefox
   cannot be started here). The toggle is off by default and a new tab stays the
   browser's own; on, a new tab ends on the overview and another address is not
   touched; off again, the new tab is the browser's own. Without the permission,
   clicking the toggle does not save `useAsNewTab: true`.

Not covered: the browser's permission prompt itself (Playwright cannot answer
it, so the redirect part runs a copy of the Firefox build with `tabs` as a
required permission), and real Firefox, Edge, Vivaldi, Brave and Opera. Only
Chromium (Chrome for Testing) ran end to end.

It uses Playwright `launchPersistentContext` with `--load-extension` and
`--disable-extensions-except` as in
[Playwright's guide](https://playwright.dev/docs/chrome-extensions), with
Chrome's sandbox on (`VERIFY_NO_SANDBOX=1` turns it off on servers that block
user namespaces) and `channel: "chromium"`: without it, headless Playwright
picks `chromium-headless-shell`, which cannot load extensions. Google Chrome
Stable ignores `--load-extension` since Chrome 137, so when no service worker
appears, the test logs it, starts again without `--disable-extensions-except`
and loads the same folders over the browser CDP session
(`Extensions.loadUnpacked`, needs `--enable-unsafe-extension-debugging`). Every
network request is refused (DNS is off) except a fake `validateToken`.

## Connect to your own server

On the sign-in screen, or under Settings → Advanced, choose **Use own server**
(**Brug egen server** in Danish). Enter the public HTTPS address of your instance, for example
`https://tid.example.com`, and select **Connect to server**. The browser asks
for access to that one address only. The extension then checks
`/.well-known/timetrack.json` before it saves the address. The server must
support API version 1.

Switching servers signs you out, clears local account data and restarts the
extension. Reopen it and sign in on the new server. Synchronise pending offline
entries first. Settings such as the theme are kept. Choose **Use TimeTrack
Cloud** to return to the default server.

Access tokens are bound to the origin of the server. API calls and the Electric
stream do not follow redirects with a token. If the permission is missing or
revoked, the call stops; the extension never sends the token to Cloud instead.
The token travels in the `Authorization: Bearer` header, never in a URL; write
calls also carry it in the POST body for servers older than #1303. Reads need a
server that accepts the header (#911, late October 2026, or later). A token
expires after 90 days without use and every call extends it; when it expires,
the extension shows the sign-in screen.

Browsers do not tell an invalid certificate apart from other network errors, so
the error text asks you to check both the address and the certificate.

The server side (`CORS_ALLOWED_ORIGINS`, `TRUSTED_ORIGINS`) is described in the
[browser extension docs](../content/docs/en/apps/browser-extension.mdx).
The store-review justification for the optional permissions is in
[STORE_REVIEW.md](STORE_REVIEW.md).

## Development

```bash
npm install              # inside browser-extension/
npm run dev              # Chrome, watch mode
npm run build            # Chrome, production build in dist/
npm run build:firefox    # Firefox build in dist-firefox/
npm run build:companion  # TimeTrack Ny fane (Chrome) in dist-companion/
npm run package:companion # store zip for TimeTrack Ny fane in release/
npm run typecheck
npm run test:build       # after build:all: manifests, entry points, classic content scripts, new tab rules, companion
```

The build uses Vite 8 (Rolldown, minified with Oxc) and TypeScript 7, the same
majors as the web app. The Gmail content script is a separate IIFE build
(`gmailContentScript` in `vite.config.ts`), because content scripts cannot
import shared chunks; `test:build` parses it as a classic script.

Development builds (`--mode development`) also allow HTTP on localhost, loopback
and private IPv4 addresses. The field shows a warning about unencrypted sign-in
and data. The exact address needs the same optional browser permission and
discovery as HTTPS. Public HTTP addresses are rejected, and production builds
require HTTPS. For a local Firefox test, copy `manifest.firefox.json` to
`dist/manifest.json` after the development build.

### Load the extension

Chrome: run `npm run build`, open `chrome://extensions/`, enable Developer mode, choose "Load unpacked" and select `dist/`.

Firefox: run `npm run build:firefox`, open `about:debugging#/runtime/this-firefox`, choose "Load Temporary Add-on" and select `dist-firefox/manifest.json`.

TimeTrack Ny fane (Chrome): run `npm run build:companion` and load `dist-companion/` the same way. It finds the main extension by its published store id, which an unpacked `dist/` does not have (and 2.9.1 does not allow the companion yet), so it shows its "extension missing or too old" message when loaded next to one. To try the two together, run `node scripts/verify-newtab.mjs`: it gives copies of both builds matching ids, adds the `web_accessible_resources` entry to the main copy, and keeps the screenshots.

Error reports use the selected server for the `brand` tag. API errors keep the brand of the server that handled the request. If the selected server cannot be read, other events are sent without a brand.

For the TimeWren build, select `dist-timewren/` or `dist-timewren-firefox/manifest.json` instead.

## Brands

The same code builds two extensions, one per store listing: **TimeTrack**
(timetrack.dk, Danish) and **TimeWren** (open source, English). The brand is
chosen at build time with `EXT_BRAND`; without it the build is TimeTrack, so the
existing scripts and the Chrome Web Store listing are unchanged.

| | TimeTrack | TimeWren |
| --- | --- | --- |
| Build | `npm run build:all` | `npm run build:timewren:all` |
| Folders | `dist/`, `dist-firefox/` | `dist-timewren/`, `dist-timewren-firefox/` |
| Store zips | `npm run package` → `release/timetrack-extension-{chrome,firefox}-v<version>.zip` | `npm run package:timewren` → `release/timewren-extension-{chrome,firefox}-v<version>.zip` |
| Default language | Danish | English |
| Default server | `https://timetrack.dk` | `https://timewren.com` (placeholder) |
| Firefox add-on id | `timetrack@timetrack.dk` | `timewren-extension@timewren.com` (placeholder) |
| Icons | `public/icons/` | `public/icons-timewren/` |

The Chrome zip is also the one to upload to Edge Add-ons. The TimeWren scripts
set `EXT_BRAND` through `scripts/with-brand.mjs`, so they work in every shell,
Windows' cmd.exe included.

Everything that differs between the brands lives in `src/brand/brands.ts`:
name, default language, default server, first-party origins, host
permissions, gecko id, store ids, icon folder, build folders and zip names.
`vite.config.ts` reads it to write the manifest (`manifest.json` and
`manifest.firefox.json` are the TimeTrack source; TimeWren gets its own
`short_name`, `default_locale`, `homepage_url`, `host_permissions`, title and
gecko id), and
the code reads it through `src/brand/index.ts`. Interface texts keep saying
"TimeTrack" in `src/i18n/messages/` and `_locales/`; the TimeWren build
replaces the name while it bundles them, so translators keep one catalog. Each
build only knows its own brand: a TimeWren build does not accept TimeTrack's
origins and vice versa, because an account belongs to one brand. It also
refuses every host under the other brand's Cloud domain (`domain`) as your own
server. Your own server ("Connect to your own server" above) works the same in
both.

`npm run verify:brand -- timetrack` or `-- timewren` checks a finished build:
manifest, icons, and that no file names the other brand or holds a URL or mail
address on its domain (the bare domain is the refused-server entry). CI runs
it for both brands.

Use Node.js 22.18 or newer for the brand checks and packaging.

**Before the first TimeWren release**, change the placeholders in
`src/brand/brands.ts`: `TIMEWREN_DOMAIN` and the hosts in `TIMEWREN_HOSTS` (the same placeholder
domains as the web app's `src/lib/brands/registry.ts`; the real ones are in
`BRANDS_CONFIG`), `infoUrl`, and `geckoId` (it cannot change after the first
upload to addons.mozilla.org). Set `chromeWebStoreId` and `listedOnAmo` once the
listings exist, so the rating link appears in the settings. The icons are
generated from the TimeWren brand kit by `node scripts/brand/generate-timewren.mjs`
in the repository root. Store texts are in
[store-assets/timewren/STORE_LISTING.md](store-assets/timewren/STORE_LISTING.md),
and the release steps in [RELEASE.md](RELEASE.md#timewren).

## Authentication

1. Open your TimeWren web app.
2. Go to Settings, then Integrations, and find the browser extension section.
3. Generate a new token and paste it into the extension popup.

The TimeWren build talks to TimeWren Cloud by default, the TimeTrack build to
TimeTrack Cloud. Both can connect to a server you host yourself, see
[Connect to your own server](#connect-to-your-own-server).

## Contributing and security

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · Privacy: [PRIVACY_POLICY.md](PRIVACY_POLICY.md)
