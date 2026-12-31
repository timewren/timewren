<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/timewren/readme-banner-dark.svg">
    <img alt="TimeWren" src="public/brand/timewren/readme-banner-light.svg" width="100%">
  </picture>
</h1>

**Open-source time tracking, prepaid hours and invoicing for freelancers and small agencies.**

[Website](https://timewren.com) · [Docs](https://timewren.com/docs) · [Install](https://timewren.com/docs/install/quick) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-1C2119.svg)](LICENSE)
[![Image on GHCR](https://img.shields.io/badge/image-ghcr.io%2Ftimewren%2Ftimewren-3F5A3A.svg)](https://github.com/timewren/timewren/pkgs/container/timewren)
[![Docs for LLMs](https://img.shields.io/badge/docs-llms.txt-8A5A2B.svg)](https://timewren.com/llms.txt)

TimeWren tracks your hours, keeps an eye on prepaid hour packages and turns time into invoices in your accounting system. The same code runs the Danish TimeTrack Cloud service. There is no closed enterprise edition and no CLA.

[Compare time tracking tools for client billing, attendance and automatic tracking](https://timewren.com/alternatives) or see [where TimeWren Cloud stores your data in the EU](https://timewren.com/european-alternative). See [six options for European freelancers](https://timewren.com/best-time-tracking-europe).

[Free calculators and timesheet templates](https://timewren.com/calculators) cover work hours, freelance rates, gross pay, overtime and utilization. They run in your browser without an account. [Sharing and exports](docs/timewren-calculators.md).

No locked features by design. Cloud sells operations, not code. See [Cloud vs. self-hosting](docs/cloud-vs-selvhost.md) for what differs between Cloud and a self-hosted instance.

```bash
curl -fsSL https://timewren.com/install.sh | bash
```

![Dashboard with a running timer](.github/assets/screenshots/dashboard.webp)

|                                                                       |                                                                          |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| ![Time entries, week view](.github/assets/screenshots/time-week.webp) | ![Prepaid hours overview](.github/assets/screenshots/prepaid-hours.webp) |
| ![An invoice](.github/assets/screenshots/invoice.webp)                | ![The client portal](.github/assets/screenshots/client-portal.webp)      |

Read the [English guides](https://timewren.com/guides) or [German Ratgeber](https://timewren.com/de/guides) for worked examples of prepaid hours, EU invoicing and GDPR checks. The [freelance retainer guide](https://timewren.com/guides/retainer-agreement-for-freelancers) includes a free agreement template. See [how to publish guides and check calculator links](docs/timewren-guides.md). Each index links to its RSS feed.

## Why TimeWren

- **Prepaid hours ("klippekort").** Clients buy a block of hours up front; every time entry draws from the balance, with alerts before it runs out and a client portal where they can follow along.
- **From hours to invoices.** Invoices as PDF, as Peppol or OIOUBL e-invoice XML, or straight into Billy, Dinero or e-conomic, with payment status synced back.
- **Track it however you work.** Live timer, manual entries, calendar, a browser extension, mobile apps and a desktop app that detects what you work on. A self-hosted instance has the web app today; see [Apps](#apps) for the other clients.
- **Privacy first.** The desktop app classifies activity on your machine; raw activity never leaves it.
- **AI-ready, on your terms.** A built-in MCP server lets Claude or ChatGPT log and look up time through OAuth, with scopes you approve and can revoke. In clients that support MCP Apps, your week timesheet and klippekort balances appear as interactive views in the chat.
- **Your language.** Complete in Danish and English, plus 16 more languages in beta (among them German, Spanish, Swedish, Norwegian, Finnish, Dutch and French) that fall back to English, with a shared glossary so terms stay consistent. See [docs/i18n](docs/i18n/README.md).
- **Teams when you need them.** Organisations, roles, team overview, approvals and audit log.

## Get started

### TimeWren Cloud

[TimeWren Cloud](https://timewren.com) includes EU hosting, backups, the official signed apps and support. There is a free plan. Paid plans start at €4 per month excluding VAT. Where yearly billing is enabled, a year costs ten monthly payments. Cloud subscriptions fund development. The service also runs in Danish as [TimeTrack](https://timetrack.dk).

New Cloud owners start on Free. The plan picker opens after the first personal time entry or 72 hours, whichever comes first. The browser remembers the plan and billing interval from the signup link separately for each account. Example time does not trigger the picker and is excluded from exports.

Solo, Team and Business include a 14-day trial. A reminder shows the amount and date three days before Stripe charges the card. When a trial ends without a paid plan, the account moves to Free and the owner receives an email explaining what changed and which members are paused.

To leave, owners delete the whole organisation under Organisation and team → Delete organisation, or their account under Settings → Danger zone. Deleting the organisation stops its TimeWren subscription in Stripe; an hourly job (`timewren-orphan-subs`) retries until Stripe confirms. Deleting an account stops the Stripe subscription only for solo workspaces that are actually deleted with it, meaning those where the user is the sole member; a team's subscription keeps running. An App Store or Google Play subscription is never stopped by a deletion and must be cancelled in the store: organisation deletion is refused until it has ended, and account deletion only goes ahead after the user confirms they will cancel it there. Every step from signup to deletion is listed in [docs/timewren-self-service.md](docs/timewren-self-service.md).

To cancel, open subscription settings. TimeWren collects the reason in Stripe's portal. TimeTrack asks in the app and explains the move to Free at the end of the paid period. Active subscribers can request a one- or two-month pause. Billing continues until an administrator arranges the pause. The weekly admin digest counts all cancellations and pause requests and shows up to 50 comments and 50 pause requests.

For TimeWren Cloud operators, set all four `STRIPE_TIMEWREN_<TIER>_YEARLY_PRICE_ID` values (PRIVAT, SOLO, TEAM and BUSINESS) to enable the yearly option. Checkout validates each EUR price against its monthly counterpart. The managed portal removes yearly options when any yearly price is missing or fails validation. A portal pinned with `STRIPE_TIMEWREN_PORTAL_CONFIGURATION` needs the yearly prices, cancellation reasons and `continue_trial` configured manually. Subscribe the Stripe webhook to `customer.subscription.trial_will_end` for charge reminders. See the [environment reference](content/docs/en/configuration/environment.mdx).

### Run your own instance

One command installs TimeWren with Docker Compose on a Linux server. See [Self-hosting](#self-hosting) below for the other paths, and the [documentation](https://timewren.com/docs) for configuration, upgrades and backups.

### Local development

Requirements: Node.js 26+, Docker and npm.

```bash
cp .env.example .env.local   # at least DATABASE_URL and BETTER_AUTH_SECRET
npm ci
npm run docker:up            # PostgreSQL
npm run db:migrate
npm run dev                  # http://localhost:3000
```

`npm run db:migrate` initializes an empty database from the checked-in SQL checkpoint, then applies newer migrations.

`npm run dev:setup` runs the database steps, seeds demo data and starts the dev server in one go.

## Self-hosting

Choose one of four installation paths. All use the same app image and environment variables, run migrations at startup and include scheduled jobs. Docker Engine with Compose v2.24+ must already be installed for the first two paths.

1. **One line**, without cloning this repository:

   ```bash
   curl -fsSL https://timewren.com/install.sh | bash
   # Public HTTPS, with DNS pointing at this server:
   curl -fsSL https://timewren.com/install.sh | bash -s -- --with-caddy --domain time.example.com
   ```

   Run in an empty installation directory, or pass `--dir /path/to/timewren`.
   Use `--version 1.2.3` to choose a release and `--url`/`--port` for
   a custom origin. No prompts, sudo or source build. Existing `.env` stays
   untouched on reruns. Upgrade with [`scripts/upgrade.sh`](https://timewren.com/docs/operations/upgrading):
   it backs up first and goes back to the old version if the new one does not start.

2. **Docker Compose**, with the prebuilt image:

```bash
VERSION=$(curl -fsSL https://api.github.com/repos/timewren/timewren/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')
curl -fsSLO https://raw.githubusercontent.com/timewren/timewren/v$VERSION/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/timewren/timewren/v$VERSION/.env.example
cp .env.example .env
echo "TIMEWREN_VERSION=$VERSION" >> .env
for v in POSTGRES_PASSWORD BETTER_AUTH_SECRET ENCRYPTION_KEY CRON_SECRET; do sed -i "s|^$v=.*|$v=$(openssl rand -hex 32)|" .env; done
docker compose up -d
# open http://localhost:3000, the first account becomes admin
```

3. **Hosting platforms:** [Coolify](deploy/coolify/), [Dokploy](deploy/dokploy/),
   [Railway](deploy/railway/) or [Render](deploy/render/). Railway's repository
   button requires adding the database, storage and scheduler manually until
   the multi-service template is published. Render requires paid services and
   asks for a 64-character hex encryption key.

   [![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new)
   [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/timewren/timewren)

   In Railway, choose **Deploy from GitHub Repo**, then `timewren/timewren`.

4. **Kubernetes:** install the dependency-free [Helm chart](charts/timewren/),
   with bundled or external PostgreSQL and optional Valkey.

See the [deployment comparison](deploy/README.md) and [self-hosting guide](docs/self-hosting.md)
for reverse proxies, TLS, upgrades, backups, mail, file storage and integrations.

## Features

New users can try a temporary client and project timer on Home or start tracking their own work immediately. The shared timer runs on a sample project in the workspace. Stopping it discards the time and cancels any unsent start for that example, even while another entry is syncing. If another tab is already sending the start, Stop waits for it to finish before clearing that session. Clear the sample client and project on Home. Neither appears in invoice creation or business exports. TimeWren Cloud offers plans to Free owners after their first saved entry in the workspace or 72 hours after signup, whichever comes first.

| Area                 | What you get                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| Time tracking        | Live timer with [server auto-pause](docs/architecture/timer-sessions.md) and [sync across web, desktop, mobile and the extension](docs/sync.md), manual entries, segments, CSV import, calendar view |
| Data exports | Organisation ZIP and legacy JSON/CSV downloads require the requesting owner or administrator to still hold that role in the original organisation. Request a new export for older unscoped links. |
| Prepaid hours        | Packages per client or project, automatic deduction, low-balance alerts, usage history with CSV and PDF export |
| Invoicing            | PDF invoices, email delivery, Billy, Dinero and e-conomic sync, e-invoice XML (Peppol BIS 3, OIOUBL 2.1)       |
| Clients and projects | Lightweight CRM, CVR lookup, rate hierarchy (project, client, default), and client hours by period and project |
| Jobs for trades | Site address with map link, materials with markup and receipts, mileage per trip at the Danish state rate or your own, with a CSV overview for tax-free allowance, a materials report per job, photos, a timesheet the client signs on your phone or through a link, and a "time and materials" or fixed-price draft invoice that also reaches Billy, Dinero and e-conomic. Choosing the trades industry renames projects to jobs; the features work for everyone. See [docs/jobs-api.md](docs/jobs-api.md) |
| Tasks                | Kanban board, recurring tasks, email-to-task                                                                   |
| Client portal        | A portal where clients see hours and balances                                                                  |
| Teams                | Organisations, roles, team day and week overview                                                               |
| Integrations         | Billy, Dinero, e-conomic, Google Calendar (per brand), Outlook and iCloud calendars, REST API, MCP server      |
| AI (optional)        | Timesheet autopilot with scored daily suggestions, any provider or local Ollama, org consent ([AI docs](content/docs/en/configuration/ai.mdx)) |

### Import from TimeLog

Enterprise owners and admins can open **Enterprise → Settings → Import from TimeLog**. Import employees first and enable the modules for the columns you use. Upload up to 20,000 rows as UTF-8 CSV, run the read-only preview, check unknown employees and locked periods, then confirm. Imports run in batches of 2,000. Replaying a batch skips matching entries, including the previous default description for blank CSV fields. New imports keep blank descriptions separate from literal “TimeLog” and “Importeret fra TimeLog” values across batches. If the file contains both employee names and email addresses, the explicit email column takes priority. The preview lists projects by customer.

```csv
Medarbejder;Dato;Timer;Kunde;Projekt;Opgave;Aktivitet;Kommentar
a@example.test;06-01-2026;1,25;North;Web;Design;Review;Layout
```

Only employee email, date and hours are required. English headers, comma-separated files, ISO dates, DD/MM/YYYY and decimal points also work. Projects belong to their customer. New tasks are marked done and historical time is non-billable. With no project column, the legacy Danish `Opgave` column names the project.

## Apps

| Platform          | Notes                                                             | Your own server                                     |
| ----------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| Web               | This repository                                                   | Yes                                                 |
| Browser extension | Chrome and Firefox, in [`browser-extension/`](browser-extension/) | Yes: enter your server's address when you sign in   |
| Desktop           | macOS and Windows, written in Rust ([licence](#license))          | Planned. Works locally without any server           |
| Mobile            | iOS in the App Store, Android in Google Play                      | Android (TimeWren): yes, it can connect to your server. iOS: planned |

Each brand has a `/download` page: `src/components/instance-pages/DownloadPage.tsx` for TimeTrack and self-hosted instances, `src/app/(timewren)/timewren-site/[locale]/download/page.tsx` for timewren.com. The server guesses the device from `User-Agent` and `Sec-CH-UA-Platform` (`src/lib/device-detect.ts`), shows it first and lists every platform below, so the page works without client JavaScript. A self-hosted instance offers the web app instead of the App Store app, which cannot connect to another server yet. On self-hosted TimeTrack, the download page, Home and the day-two email also point Android users to the web app because the TimeTrack Android app only connects to Cloud. For TimeWren, if a brand's `playLive` flag is turned off again and `androidApkUrl("timewren")` (`src/lib/app-stores.ts`) is set, the instance page shows the APK download button and a note that the Android app can connect to this server instead of the Play link; it follows the flag by itself.

- **Store links** live in one place, `src/lib/app-stores.ts`: `https://apps.apple.com/app/id6812371822` (TimeTrack) and `https://apps.apple.com/app/id6832757501` (TimeWren), without a country, so Apple picks the visitor's own store. The same IDs drive Safari's Smart App Banner on both marketing sites.
- **Google Play** listings are public on the Mahoje Play account under their own package names: `https://play.google.com/store/apps/details?id=dk.mahoje.timetrack` and `?id=com.mahoje.timewren` (the iOS bundle ids `dk.timetrack.app` and `com.timewren.app` are unchanged). `playLive: false` for a brand in `STORE_APPS` hides its Play link again and shows "coming soon"; the download pages' Android text, the TimeTrack home page's platform list, the Play links on `timeregistrering-app/page.tsx` and `SegmentPage.tsx`, and the TimeWren home page's app list follow the flag by themselves. Running prose that says the Android app is in Google Play does not (`grep -rn "Google Play" src` finds it).
- **Desktop sync** respects [module permissions and client access](docs/ENTERPRISE-FEATURES.md). Full and incremental sync omit invoices, invoice lines and prepaid packages the user cannot read. Deletion notices use the client recorded at deletion time, including the project client for time entries. Permanent client deletion removes assignments, so members limited to assigned clients miss deletion notices for that client and its records.
- **Desktop installers** come from the brand's updater manifest (`latest.json`) in the releases repo (`src/lib/desktop-installers.ts`): TimeTrack is the repo's latest release, TimeWren the fixed tag `timewren-stable`, which is never "latest".
- **Badges** are Apple's official "Download on the App Store" SVGs in `public/badges/app-store/` (en, da, de, es; black and white), served from this app, not hotlinked.

## Tech stack

Next.js 16, React 19 and TypeScript · tRPC 11 · Drizzle ORM on PostgreSQL · Better Auth (OAuth, passkeys, 2FA) · Tailwind CSS 4 · Biome · Vitest and Playwright.

## Commands

```bash
npm run dev        # Development server
npm run dev:setup  # Docker + migrate + dev
npm run build      # Production build (BUILD_PROFILE=selfhost: without the Cloud marketing site)
npm run lint       # Biome linter
npm run db:studio  # Database GUI
npm test           # Unit tests (Vitest, no database needed)
npm run test:e2e   # E2E tests (Playwright, needs PostgreSQL)
```

## Environment

Copy `.env.example` to `.env.local`:

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/freelance_crm"
BETTER_AUTH_SECRET="your-secret"
NEXT_PUBLIC_APP_URL="http://localhost:3000"
CRON_SECRET="your-cron-secret"
RESEND_API_KEY=""  # Email via Resend. Or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASSWORD; with neither, skipped sends are logged
REQUIRE_EMAIL_VERIFICATION="true"  # "false" only works without a mail transport (self-hosting); the server warns
ADMIN_EMAIL=""  # Becomes instance admin on sign-up/login; without it, the first user becomes admin
STORAGE_DRIVER=""  # "local" = files on disk under STORAGE_LOCAL_PATH (Docker volume) instead of S3
ENCRYPTION_KEY=""  # 64 hex chars (openssl rand -hex 32): AES-256-GCM key for stored tokens and credentials
EMAIL_SYNC_STORE_ATTACHMENTS="false"  # "true" = IMAP sync uploads attachment files (private S3); default stores metadata only
```

Verification links last 72 hours. TimeWren can send two reminders to unverified password signups, after 20 and 72 hours. The welcome email follows verification and goes out immediately for verified OAuth signups.

Run `drip-emails` every hour (`0 * * * *`) so it can check when the day-two email is due. Only the daily run at 09:00 Copenhagen time processes pending welcome emails and verification reminders.

### Brand and marketing pages (self-hosting)

- Marketing pages that define `openGraph` must include `images` because Next.js replaces the layout object. Use `["/opengraph-image"]` for the branded default or a page-specific preview such as `/api/og?title=...`. Marketing robots rules allow this image route with query parameters while keeping the rest of `/api/` blocked.

- `NEXT_PUBLIC_BRAND=timewren|timetrack` picks the product name, logo and mail branding. It is runtime configuration: set it as an ordinary environment variable when the container starts (the server reads it per request and hands it to the browser via `/runtime-config.js`), so one image serves any brand and URL without a rebuild. Default (unset) is `timewren`; Mahope's cloud runs with `timetrack`, so set `NEXT_PUBLIC_BRAND=timetrack` in the runtime environment of every TimeTrack Cloud deployment (including beta), or it silently switches to TimeWren.
- The published image is built with `BUILD_PROFILE=selfhost`, which leaves the Cloud marketing site and the TimeWren website out of the build (`scripts/build.mjs`, [docs/self-hosting.md](docs/self-hosting.md#build-profiles)). The build is shorter and the image about a third smaller. Instance pages and the app are unchanged. `NEXT_PUBLIC_MARKETING_URL` only enables marketing pages in a build made with `BUILD_PROFILE=full` (the default for `npm run build`).
- `SUPPORT_EMAIL` / `NEXT_PUBLIC_SUPPORT_EMAIL` override the support address shown in the app and mails (default `support@<EMAIL_DOMAIN>`).
- On self-hosted domains, set `NEXT_PUBLIC_MARKETING_URL` explicitly to enable the marketing site for either brand. Without it, `/` redirects to the dashboard and other marketing routes return 404. If you run an existing image with a different app URL or brand, set the marketing URL again to opt in. With marketing enabled, shared navigation and site metadata use the running marketing URL and brand. Editorial metadata and page copy describe TimeTrack Cloud, including its pricing and publisher. The public Cloud data processing agreement PDF is only available on TimeTrack Cloud. The allowlist lives in `src/lib/marketing-guard.ts`.

### Telemetry (self-hosting)

A self-hosted instance sends **no telemetry, no analytics and no error reports to the maintainers** by default. Nothing points at Mahope's hosts or accounts unless you set it yourself:

- Web analytics is off by default. See [Umami analytics](#umami-analytics).
- `NEXT_PUBLIC_SENTRY_DSN` enables error reporting to any Sentry-compatible server (Mahope Cloud: Fejlspor, see [docs/observability.md](docs/observability.md)). Unset = no reports. Query strings and token paths are stripped before sending.
- Set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` at runtime to enable Cloudflare Turnstile for browser password registration and magic-link requests. Allow the app hosts in Cloudflare. Only the site key reaches the browser. Leave either unset to disable the widget and verification.
- Native Expo and API clients without browser headers (Origin or Sec-Fetch-Site) do not need a challenge. These headers can be omitted by bots. Password signup attempts and all magic-link requests share hourly signup limits of 3 per IP and 15 per IPv4 /24 or IPv6 /64. Above these limits, existing accounts can still receive login links (5 requests per 15 minutes). A new address gets the same response but no email. Delivery runs after the response. Check server logs for cleanup, account lookup or delivery failures. If cleanup fails, the account and brand checks still run. Set `RATE_LIMIT_BACKEND=valkey` for shared counters. Configure a trusted proxy to append the client IP to X-Forwarded-For or overwrite X-Real-IP. Missing or invalid addresses share one bucket.
- `NEXT_PUBLIC_SENTRY_RELEASE` identifies the build in browser, server and edge events. Cloud CI sets `timetrack@<package version>-<git SHA>`. For local builds pass the same variable at build time (Docker falls back to `APP_VERSION`). Filter on the `brand` tag to separate TimeTrack and TimeWren within production.
- When a deploy invalidates a lazy chunk, the browser retries with one full reload per tab per minute, even without Sentry. Blocked session storage disables automatic reload. These failures are excluded from error reports.
- Private source maps are optional. Cloud CI uses the GitHub secret `FEJLSPOR_AUTH_TOKEN` (Fejlspor project write token for `timetrack`) and `SENTRY_URL=https://fejlspor.mahoje.dk/`. Docker requires both the URL build argument and `--secret id=sentry_auth_token,env=SENTRY_AUTH_TOKEN`. Never pass the token as a build argument. The Next.js plugin uploads for the same release (org `mahope`, project `timetrack`). Without credentials Docker skips upload. Public static files exclude maps either way. A release alone cannot decode minified stacks. On a release tag in our own repository, the build stops if the token is empty and fails if Fejlspor cannot verify the maps (docs/RELEASING.md); forks, pull requests and self-hosted builds need no token.
- Auth origins come from `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_MARKETING_URL` and an optional comma-separated `TRUSTED_ORIGINS`. The same list decides which pages may send write calls with a session cookie to tRPC and the other API routes, so add every extra host that serves the app. The mobile/desktop app schemes are always allowed.
- `EMAIL_DOMAIN`, `PERSONAL_FROM_EMAIL`, `PERSONAL_REPLY_TO_EMAIL` and `FEEDBACK_TO_EMAIL` control generated mail addresses. Unset = default sender, no Reply-To, and in-app feedback, trial-extension and pause requests are not mailed (feedback goes to Discord only).
- `TRUSTED_ORIGINS` www-variants are added only for bare two-label domains (`example.com`, not `example.co.uk`); list other variants explicitly.

### Umami analytics

TimeWren keeps the latest signup link’s placement and optional plan alongside validated campaign tokens. See [telemetry](docs/telemetry.md) for the fields sent on clicks and completed signups.

The shared Cloud image uses Umami on timetrack.dk and timewren.com (including www and TimeWren docs). Custom hosts and app layouts never load the script. Umami sets no cookies, uses no cross-site identifiers and stores no personal data, so it runs on both sites without cookie consent. Both respect Do Not Track, Global Privacy Control, `localStorage umami.disabled`, and earlier statistics refusals. The statistics switch at the bottom of the site stores a preference shared with the signup subdomain, independently of Google Ads consent. App signup events are suppressed if no statistics choice is available there. Registration sends only fixed start and completion events with the method (email, OAuth or SMS), without a pageview or app URL. On TimeWren, `signup_completed` records the landing page ID in `page` separately from the CTA placement in `kilde`. Only registered landing IDs pass through email signup and the new-account OAuth callback. On TimeTrack, compare `calculator_cta_click` (tool) with `signup_completed` (kilde) by calculator slug. Only the result button emits the calculator click event. Permanent signup links retain the source for registration. Both brands use the same `calculatorSource` allowlist for `kilde`. It accepts the five Danish TimeTrack calculator slugs and the six English TimeWren tool slugs on either registration URL. Attribution follows the direct registration link, including the new-account OAuth redirect. No calculator inputs are sent.

Pass `NEXT_PUBLIC_UMAMI_SCRIPT_URL` (https://stats.mahoje.dk/script.js), `NEXT_PUBLIC_UMAMI_WEBSITE_ID` (timetrack.dk) and `NEXT_PUBLIC_UMAMI_WEBSITE_ID_TIMEWREN` (timewren.com) at build time. Use different website UUIDs. Set `NEXT_PUBLIC_UMAMI_COLLECT_URL` to the full collector endpoint (https://stats.mahoje.dk/api/c) for direct signup and tool events. Without it, signup assumes `api/send` next to the script and tools use the tracker. Leave all four unset for self-hosting. Rebuild after changes.

For the admin traffic tab, set `UMAMI_API_URL` (https://stats.mahoje.dk/api) and either `UMAMI_API_TOKEN` (Bearer token) or `UMAMI_API_USERNAME` and `UMAMI_API_PASSWORD` at server runtime. Use a read-only account with access to both websites. Never put credentials in the build. The combined view adds site totals without deduplicating visitors across sites.

## Project Structure

```
src/
├── app/              # Next.js routes
├── components/       # React components
└── lib/
    ├── db/           # Drizzle schema
    ├── trpc/         # API routers
    └── integrations/ # Billy, Dinero, e-conomic, calendars
drizzle/              # SQL migrations
browser-extension/    # Browser extension
```

### Browser extension builds

In `browser-extension/`, use Node.js 22.18 or newer and run `npm ci`. The default is TimeTrack. Set `EXT_BRAND=timewren` for a TimeWren build, or run `npm run build:timewren:all` for Chrome and Firefox. Load `dist-timewren/` or `dist-timewren-firefox/manifest.json`. Both open the overview from the popup. Only Firefox offers an optional new-tab setting. See [extension build and packaging](browser-extension/README.md#brands).

## Contributing

Bug reports, translations, integrations and fixes are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; every commit needs a DCO sign-off (`git commit -s`).

To regenerate the documentation screenshots with fictional data, see the [local screenshot workflow](scripts/screenshots/README.md), which runs its Cloud isolation check directly over loopback with a two-minute deadline per route.

## License

TimeWren is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must make your source code available to its users.

The browser extension in [`browser-extension/`](browser-extension/) is MIT-licensed, so it can be distributed through the browser stores. The desktop and mobile apps are AGPL as well; the mobile app has an [additional permission](licenses/MOBILE-APP-STORE-EXCEPTION.md) for distribution through the Apple App Store and Google Play. See [LICENSE](LICENSE) for the exact paths and [docs/licensing.md](docs/licensing.md) for the terms of the official desktop builds: free for personal use, and a one-time business licence without an account (69 euros for TimeWren, see [timewren.com/desktop](https://timewren.com/desktop)).

The TimeTrack and TimeWren names and logos are not covered by the code license; see [TRADEMARK.md](TRADEMARK.md).

---

**TimeWren** · [timewren.com](https://timewren.com) · made in Denmark by [Mahope](https://mahoje.dk)

### Mobile subscriptions
See [store billing](docs/store-billing.md) for the RevenueCat webhook, the two brand catalogs and coexistence with legacy Apple and Play verification.
The [import runbook](docs/store-billing.md#one-time-import) defaults to a read-only preview.
Deploy the compatible storeBilling.config before enabling RevenueCat clients. Older builds retain the original TimeTrack verification path.

Store checkout is blocked during pauses and payment retries to prevent a second subscription.
