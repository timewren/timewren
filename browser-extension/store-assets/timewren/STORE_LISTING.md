# Store listing: TimeWren for Chrome Web Store, Edge Add-ons and Firefox

Draft for the TimeWren build (`npm run package:timewren`). Nothing is uploaded,
and no TimeWren listing exists yet. What is needed before the first upload is
in [RELEASE.md](../../RELEASE.md#timewren).

Written to the same rules as the TimeTrack listing: no emoji, no dashes as
punctuation, no exclamation marks, "client" not "customer", TimeWren in the
third person, concrete numbers instead of "effortless".

Placeholders: every `timewren.com` address below is the placeholder domain from
`src/brand/brands.ts`. Replace them with the real TimeWren Cloud domain before
the listing is submitted.

## Name

TimeWren - Time tracking

(From `_locales/en/messages.json` → `extName`, branded at build time.)

## Short description

Max. 132 characters.

> Start a timer from your browser and see the hours left on a client's prepaid package. For TimeWren Cloud or your own server.

(124 characters)

## Detailed description

How many hours does the client have left? With TimeWren in your browser you start the timer on a client with one click, and the prepaid package sits right below it: 7 h left of 20, shown as holes that fill up as the hours are used.

TimeWren is open-source time tracking for freelancers and small agencies, with prepaid hours and invoicing. The extension works with your TimeWren Cloud account or with a TimeWren server you host yourself, so a timer you start here also shows up in the web app.

**What the extension does**

Timer. Start, pause and stop the timer from the popup. Alt+Shift+S starts the timer or pauses it. Pick a client and project, and the time is saved to your account when you stop.

Prepaid packages. If the client has a prepaid package of hours, TimeWren deducts the time from it when the timer stops. The popup shows the balance as what is left and marks packages with a low balance and packages that expire soon.

Quick entry. Forgot the timer? Enter the hours afterwards: pick a client, type 1.5 h and save. Alt+Shift+N opens the form.

Overview. Open the timer, today’s hours, this week’s calendar and your prepaid packages from the popup. Firefox users can also opt in to show the overview on new tabs.

Suggestions from the page. When you are on a page that matches a client or project, the extension suggests it. Suggestions are based on names and domains, not on AI, and can be turned off.

Reminders and idle time. A reminder late in the day if you have logged fewer hours than the limit you set, and a question if you were away from the computer while the timer was running.

Offline. If the connection drops, the entry is stored locally and sent when you are back online. It is saved only once.

Your own server. Run TimeWren yourself and point the extension at it under Settings → Advanced. The browser asks for access to that one address only.

Light and dark mode. Follows your system theme, or pick one yourself.

**What you need**

A TimeWren Cloud account at timewren.com, or your own TimeWren server.

**Open source**

The extension is MIT-licensed, and the TimeWren server is AGPL-3.0. The source code, issues and release notes are on GitHub.

## Category

Productivity

## Languages

English (default). The interface also ships in Danish, German, Spanish and the
other languages in `_locales/`; the listing text itself is English only for now.

## Single purpose

Time tracking for TimeWren users: start and stop a timer, log time and see the
balance of prepaid hour packages from the browser.

## Permission justifications

Chrome Web Store asks for one justification per permission. Same permissions
as the TimeTrack build; only the host permission differs.

| Permission | Justification |
| --- | --- |
| `storage` | Stores the sign-in token, the settings, the offline queue and the site-to-project links locally. |
| `alarms` | Refreshes the timer state at intervals, sends the offline queue and checks the daily reminder. |
| `notifications` | Shows messages about the timer, reminders and the question about time while you were away. |
| `activeTab` | When the popup opens, reads the address, title and icon of the active tab to suggest a project. Nothing is sent. |
| `identity` | Opens the sign-in window on the selected server and receives the access token afterwards. |
| `idle` | Detects whether the computer is active, idle or locked, so a running timer can ask whether the away time counts. |
| `tabs` (Firefox only, optional) | Recognise a new tab when you opt in to the overview. Chrome leaves the new tab alone. |
| Host permission `timewren.com`, `www.timewren.com`, `app.timewren.com` | All communication with TimeWren Cloud: sign-in, timer, time entries and realtime sync. |
| Optional host permission `https://*/*` (and `http://*/*` in development builds) | Requested only when the user selects "Connect to server", for that one origin, to talk to a self-hosted TimeWren server. See [STORE_REVIEW.md](../../STORE_REVIEW.md). |
| Content script on `mail.google.com` | Shows the "Create task" button in an open Gmail message. Nothing is sent until the user clicks it. |
| Remote code | None. All code is in the package. |

## Data use (Chrome privacy form, Firefox data collection)

- Authentication information: the access token for the selected server.
- Personal communications: subject, sender, date and up to 1,000 characters of
  an email, only when the user clicks "Create task" in Gmail.
- Technical data (Firefox: optional `technicalAndInteraction`): error reports
  to Sentry, only in builds made with `VITE_SENTRY_DSN`, and in Firefox only
  with the user's consent.
- No data is sold or used for advertising.

## Other fields

- Homepage: https://timewren.com/docs/apps/browser-extension (placeholder, from `infoUrl` in `src/brand/brands.ts`)
- Support: support@timewren.com (placeholder, as in the web app's brand registry)
- Privacy policy: https://timewren.com/privacy (placeholder; the page does not exist yet, see RELEASE.md)

## Icons and images

- Extension icons (16, 32, 48, 128, plus the "timer running" set):
  `public/icons-timewren/`, generated from the TimeWren brand kit by
  `node scripts/brand/generate-timewren.mjs` in the repository root.
- Store icon (128 × 128): `public/icons-timewren/icon-128.png`.
- Screenshots (1280 × 800) and promo tiles: not made yet.
  `scripts/store-assets.mjs` renders the TimeTrack ones; it needs a TimeWren
  variant before the first upload.
