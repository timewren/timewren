# Telemetry and outbound connections

This page lists every outbound connection the app can make, whether it is on by default, and which setting turns it on or off. It describes what the code does today. If you find a connection that is not listed here, that is a bug in this page; please open an issue.

TimeTrack has no usage reporting, no "phone home" call and no install counter. No feature is gated behind telemetry, analytics or billing settings.

## Summary

| Connection                                                      | Default                          | Controlled by                                                                 |
| --------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------- |
| Error reports (Sentry-compatible)                               | Off                              | `NEXT_PUBLIC_SENTRY_DSN` (build time)                                         |
| Umami public site analytics | Off | Script URL and matching website ID at build time |
| Umami API (admin traffic) | Off | Server URL, credentials and website IDs |
| Google Ads tag (`gtag.js`)                                      | Off (on for TimeTrack Cloud)     | `NEXT_PUBLIC_GOOGLE_ADS_ID`                                                   |
| GitHub release lookups                                          | Off (on for TimeTrack Cloud)     | `NEXT_PUBLIC_DESKTOP_RELEASES_REPO`, `DESKTOP_UPDATER_REPO`, `CHANGELOG_REPO` |
| API docs page loads a script from jsDelivr                      | On when `/api/v1/docs` is opened | Not configurable by env today                                                 |
| Feature integrations (mail, S3, AI, CVR, accounting, push, ...) | Off until configured             | Their own settings, see the last section                                      |

## Brand defaults

With `NEXT_PUBLIC_BRAND=timetrack` (Mahope's hosted TimeTrack Cloud) two more connections are on by default. Any other brand, including a self-hosted TimeWren with an empty or missing value, leaves them off until you set the variable yourself:

**Google Ads tag.** `src/components/GoogleAds.tsx` (rendered by `src/components/DocumentLayout.tsx`) loads `https://www.googletagmanager.com/gtag/js` only when `getGoogleAdsId()` in `src/lib/google-ads.ts` returns an ID: `NEXT_PUBLIC_GOOGLE_ADS_ID`, or Mahope's account on the TimeTrack brand. Nothing is loaded or sent before the visitor accepts marketing cookies in the cookie banner. After that it runs only on public pages and the app pages listed in `src/lib/google-ads-page.ts`, never on a page opened from a personal link, and it stops when consent is withdrawn.

**GitHub release lookups.** `src/lib/release-repos.ts` returns no repository unless one is configured (or the brand is TimeTrack), and then no request is made. When configured, the server calls the GitHub API for the desktop download card and the app drawer (`/api/desktop/latest-release`, kept for an hour, and longer while GitHub does not answer, `NEXT_PUBLIC_DESKTOP_RELEASES_REPO`), the download page, the changelog page (`CHANGELOG_REPO`) and the desktop auto-update endpoint (`DESKTOP_UPDATER_REPO`). The browser only contacts GitHub when someone clicks a download link. These requests carry no app data, only the server's IP address. `GITHUB_TOKEN` only raises the rate limit.

## Known gaps in "none by default"

**API docs page.** `GET /api/v1/docs` returns a page that loads `@scalar/api-reference` from `https://cdn.jsdelivr.net` in the visitor's browser (`src/app/api/v1/docs/route.ts`). The fonts and styles allowed from the same host in the CSP are used by the same page.

## Error reporting

Off unless `NEXT_PUBLIC_SENTRY_DSN` is set. Any Sentry-compatible server works; Mahope Cloud uses its own Fejlspor in the EU ([observability.md](observability.md)). The value is read in three places: the browser (`src/instrumentation-client.ts`), the Node server (`sentry.server.config.ts`) and the edge runtime (`sentry.edge.config.ts`). It is baked in at build time, so pass it as a Docker build argument. With no DSN the Sentry client is created disabled and sends nothing.

- `NEXT_PUBLIC_SENTRY_BROWSER_ENABLED=false` turns off the browser part only (it defaults to on once a DSN exists).
- Only errors are sent. Tracing, session replay and client reports are not enabled.
- Personal data collection is switched off in `src/lib/sentry/data-collection.ts`: no user info, no cookies, no request bodies, no query parameters, and request headers are filtered to a short allowlist. `src/lib/sentry/scrub-urls.ts` also strips query strings and token paths from URLs, `Referer` and breadcrumbs before sending.
- Events from `localhost` are dropped before sending (`src/lib/utils/sentry-filter.ts`).
- Server and edge reports carry no console breadcrumbs, because server log lines can contain customer data.
- Server errors reported: unexpected errors (not 4xx) in the REST API, desktop sync and the `/api/trpc` handler, failed or rejected RevenueCat webhook events (event type and store only), and one report per cron run with failed items. Error texts are cleaned of query values, quoted input and email addresses first (`src/lib/utils/sentry.ts`); record ids are never part of the message.
- Source-map upload and the `/monitoring` tunnel route (`next.config.ts`) exist only when the build has an auth token and `SENTRY_URL`. The Dockerfile reads the token from the BuildKit secret `sentry_auth_token` and sets `SENTRY_DISABLED=1` without it. The tunnel only works for sentry.io DSNs; the browser client posts directly to the DSN host.
- `SENTRY_API_URL`, `SENTRY_ACCESS_TOKEN`, `SENTRY_AUTH_TOKEN` and `SENTRY_WEBHOOK_SECRET` are used only by the optional Sentry webhook and issue lookup (`src/app/api/webhooks/sentry/route.ts`, `src/lib/sentry/issue-environment.ts`). Without a token, no lookup is made.

## Page analytics (Umami)

The shared Cloud image uses Umami on timetrack.dk and timewren.com (including www and TimeWren docs). Custom hosts and app layouts never load the script. A page address is only sent when it is made of plain words, like those of our own pages. The 404 page and every other address are sent as `/404` (`publicPath` in `src/lib/marketing/public-path.ts`). Umami sets no cookies, uses no cross-site identifiers and stores no personal data, so it runs on both sites without cookie consent. Both respect Do Not Track, Global Privacy Control, `localStorage umami.disabled`, and earlier statistics refusals. The statistics switch at the bottom of the site stores a preference shared with the signup subdomain, independently of Google Ads consent. App signup events are suppressed if no statistics choice is available there, with one exception: when statistics are allowed on timetrack.dk, a click on a signup link adds the fixed marker `statistik=1` to the link. With the marker, app.timetrack.dk sends the two signup events, unless a stored refusal, Do Not Track or Global Privacy Control says no. Nothing is stored, the marker is never sent to Umami, and it is removed from the address after a completed signup by email or through Google, Microsoft, GitHub or Discord. A direct visit to signup has no marker and sends nothing without a stored choice.

Registration sends only two fixed events, without a pageview or app URL: `signup_started` with the method, and `signup_completed` with the method, the calculator it came from (`kilde`) and, on TimeTrack, the plan (`privat`, `solo`, `team`, `business`) and the `ref` of the page. Only the plans and refs that our own pages set are sent (`src/lib/marketing/signup-refs.ts`); anything else in the address is dropped.

Each click on a signup link sends `cta_signup_click` with its placement (for example `nav_mobile_top`, `hero`, `bottom`, `pricing_plan`, `calculator_result`, or `article` and `tool_text` for links in blog posts and tool pages), the page, the traffic source and the plan of the button. Links to our own app host are not counted as outbound links.

TimeWren adds a few events, all without cookies and never with typed text: `github_click` (a link to github.com/timewren), `install_copy` (a copied install command, with the install method and page), `docs_search` (only the number of results, never the search text), `cta_signup_click` (placement, landing page, traffic source and optional plan) and, on `signup_completed`, the placement (`kilde`), the plan and the `utm_source`, `utm_medium` and `utm_campaign` of the visit. The click source from the URL or attribution cookie must pass the same token check as the stored campaign values. Each signup click replaces both placement and plan, so a link without a plan clears a previous selection. The utm values are remembered in the tab's session storage, only after the analytics check passes, and only short tokens of letters, digits, dot, dash and underscore are kept.

### The TimeTrack sign-up funnel

The steps on timetrack.dk, by landing page. `landing` is the path of the first page of the visit. It is kept in memory only, limited to words and a year between 2000 and 2099, so an id or a query can never be sent (`landingPath` in `src/lib/marketing/signup-refs.ts`), and follows the sign-up link to app.timetrack.dk as the parameter `landing`. TimeWren sends none of these extra fields.

| Step | Event | Data | Sent by |
| --- | --- | --- | --- |
| Use a calculator | `tool_used` | tool | `UmamiToolAnalytics` |
| Click the next step under a result | `calculator_cta_click` | tool; step `signup`, `timesheet` (download a month sheet) or `rate` (on to the hourly rate calculator) | `trackCalculatorStep`, `trackLink` |
| Click a sign-up link | `cta_signup_click` | landing, placement, page with the link, traffic source, optional plan | `trackLink` |
| Open and finish sign-up | `signup_started`, `signup_completed` | landing, method; `kilde`, `ref` and plan on completion | `trackSignup` |

What a visitor types in a calculator is never in an event or an address. How to read the numbers, and what they leave out: [marketing/seo-round-2026-12.md](marketing/seo-round-2026-12.md#reading-the-funnel).

### The TimeWren Cloud funnel

The steps from the site to a paying customer, in order. Every step after signup is sent from the app on timewren.com in the same way as `signup_completed`: one direct POST to the collector with a fixed path (`/dashboard/settings/subscription`), no tracker script, no referrer, no cookies, and only when the statistics check passes (`trackCloudFunnel` in `src/lib/umami-events.ts`). Event data is limited to a known plan (`free`, `privat`, `solo`, `team`, `business`), an interval (`month`, `year`) and a whole number of days; anything else is dropped (`funnelEventData`). No names, emails, organisation ids, amounts or free text.

| Step | Event | Data | Where it fires |
| --- | --- | --- | --- |
| Click a signup link on the site | `cta_signup_click` | placement, landing page, traffic source, optional plan | `trackLink` (site) |
| Open and finish signup | `signup_started`, `signup_completed` | method; placement, plan and `utm_*` on completion | `trackSignup` (register page) |
| First time entry, second active day, active in week two | `activation.first_time_entry`, `activation.second_active_day`, `activation.active_week_2` | minutes since signup | `product_events` in the database (#91, #1458), not Umami; see the admin funnels |
| Start Stripe Checkout | `checkout_started` | plan, interval | `TimewrenBillingPanel` after Stripe created the session |
| Return from a paid checkout | `checkout_completed` | plan, interval | the subscription page on `?success=true`, only for a checkout started in the same tab (session storage), and only there: the webhook does not send it, so it is never counted twice |
| See the trial banner | `trial_ending_seen` | plan, days left | `DashboardShell`, only while the banner is actually shown (a closed banner does not count), once per remaining day per browser (local storage) |
| Change plan or interval in the customer portal | `plan_changed` | new plan, new interval | `TimewrenBillingPanel` on return from the portal (`?portal=return` on the return URL), by comparing the subscription before and after for the same organisation (refetched after 4 and 12 seconds while the webhook catches up). The organisation id stays in session storage and is never sent |
| Cancel in the customer portal | `subscription_cancelled` | plan, interval before cancelling | as above; a cancellation wins over a plan change in the same visit, and renewing is not counted |

On TimeTrack, `checkout_started` and `checkout_completed` are sent from app.timetrack.dk with the same rules and the same data (plan and interval), when a customer goes to checkout from the subscription page or from the page shown after an expired trial. A checkout started from the last onboarding step is not counted, because it returns to the dashboard and not to the subscription page. The app host sends them only for visitors who have switched statistics on; without a stored choice it sends nothing. The other steps in the table are TimeWren only.

Funnel steps that happen in Stripe without a return to the app (a portal tab that is closed, a renewal) are not counted; the session-storage snapshot of a portal visit expires after 30 minutes. Self-hosted instances send none of these events, because they have no Umami website for their host.

Pass `NEXT_PUBLIC_UMAMI_SCRIPT_URL` (https://stats.mahoje.dk/script.js), `NEXT_PUBLIC_UMAMI_WEBSITE_ID` (timetrack.dk) and `NEXT_PUBLIC_UMAMI_WEBSITE_ID_TIMEWREN` (timewren.com) at build time. Use different website UUIDs. Set `NEXT_PUBLIC_UMAMI_COLLECT_URL` to the full collector endpoint (https://stats.mahoje.dk/api/c) for direct signup and tool events. Without it, signup assumes `api/send` next to the script and tools use the tracker. Leave all four unset for self-hosting. Rebuild after changes.

For the admin traffic tab, set `UMAMI_API_URL` (https://stats.mahoje.dk/api) and either `UMAMI_API_TOKEN` (Bearer token) or `UMAMI_API_USERNAME` and `UMAMI_API_PASSWORD` at server runtime. Use a read-only account with access to both websites. Never put credentials in the build. The combined view adds site totals without deduplicating visitors across sites. The admin tab groups private pages, for example as `/portal/t/*`, and referring pages by domain.

## Desktop app usage events

`POST /api/desktop/analytics` accepts anonymous event names from the desktop app and stores them in your own database (table `desktop_analytics`). Nothing is forwarded to a third party. This is a receiving endpoint, not an outbound call, and it only has data if a desktop app is pointed at your instance.

## Product events (your own database)

The app writes a few business events to the `product_events` table in your own database (`src/lib/telemetry/track.ts`). Nothing is sent anywhere; the table exists so an operator can see whether new users get started. Rows hold the user ID, the workspace ID, the event name, the source (`web`, `extension`, `desktop`, `api`) and a small metadata object. Metadata never contains names, email addresses or typed text. Rows are deleted with the account.

Events on the way from signup to the first time entry:

| Event | When | Metadata |
| --- | --- | --- |
| `signup.email_verified` | The address is confirmed, or the account came from an OAuth provider with a confirmed address. Once per user. | `minutesSinceSignup` |
| `onboarding.skipped` | The welcome card on Home is closed before the user has any time entry. Once per user. | `surface` (`welcome`) |
| `activation.first_time_entry` | The first time entry. Once per user. | `minutesSinceSignup` |
| `checklist.step_done` | A step in the Home checklist is done for the first time: `time`, `clientRate`, `billing`, `device` or `invite`. Once per user and step. | `step` |
| `checklist.dismissed` | The checklist is closed. Once per user. | none |
| `activation.second_active_day` | Time on a second local day. Once per user. | none |
| `activation.active_week_2` | Activity on days 7 to 14 after signup. Once per user. | none |

The funnel below counts users created 7 to 60 days ago, per brand. "Logged in" uses the onboarding row that the first visit to Home creates; sessions expire and cannot be used for this. Run it read-only, for example with `psql` in the database container.

```sql
WITH cohort AS (
  SELECT u.id, u.brand, u."createdAt" AS created_at, u."emailVerified" AS verified
  FROM "user" u
  WHERE u."createdAt" BETWEEN now() - interval '60 days' AND now() - interval '7 days'
    AND u.email NOT LIKE '%@example.invalid'
),
ev AS (
  SELECT pe.user_id, pe.event, min(pe.created_at) AS at,
         min((pe.metadata->>'minutesSinceSignup')::int) AS minutes
  FROM product_events pe
  JOIN cohort c ON c.id = pe.user_id
  GROUP BY pe.user_id, pe.event
),
-- Only real entries: the example data from "Prøv med eksempeldata" has 11
-- entries on different dates (same rule as nonDemoTime in src/lib/demo/time.ts)
firsts AS (
  SELECT te.user_id, min(te.created_at) AS first_at,
         count(DISTINCT te.date::date) AS days
  FROM time_entries te
  JOIN cohort c ON c.id = te.user_id
  WHERE te.source IS DISTINCT FROM 'demo'
    AND NOT EXISTS (SELECT 1 FROM clients dc
                    WHERE dc.id = te.client_id AND dc.is_demo_data)
    AND NOT EXISTS (SELECT 1 FROM projects dp
                    JOIN clients dc ON dc.id = dp.client_id
                    WHERE dp.id = te.project_id AND dc.is_demo_data)
  GROUP BY te.user_id
)
SELECT
  c.brand,
  count(*) AS signed_up,
  count(*) FILTER (WHERE c.verified) AS verified,
  count(op.user_id) AS logged_in,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ev WHERE ev.user_id = c.id AND ev.event = 'onboarding.skipped')) AS skipped_welcome,
  count(f.user_id) AS tracked_time,
  count(*) FILTER (WHERE f.first_at < c.created_at + interval '1 day') AS tracked_on_day_1,
  count(*) FILTER (WHERE f.days >= 2) AS tracked_on_2_days,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ev WHERE ev.user_id = c.id AND ev.event = 'activation.active_week_2')) AS active_week_2,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY v.minutes) AS median_minutes_to_verify
FROM cohort c
LEFT JOIN onboarding_progress op ON op.user_id = c.id
LEFT JOIN firsts f ON f.user_id = c.id
LEFT JOIN ev v ON v.user_id = c.id AND v.event = 'signup.email_verified'
GROUP BY c.brand
ORDER BY c.brand;
```

Checklist steps reached, per step:

```sql
SELECT pe.metadata->>'step' AS step, count(DISTINCT pe.user_id) AS users
FROM product_events pe
JOIN "user" u ON u.id = pe.user_id
WHERE pe.event = 'checklist.step_done'
  AND u."createdAt" > now() - interval '60 days'
GROUP BY 1
ORDER BY 2 DESC;
```

`signup.email_verified` and the checklist events start counting when this version is deployed; older accounts only appear in the columns that read `"user"`, `onboarding_progress` and `time_entries` directly.

## Finding unused API procedures

With `TRPC_LOG_FIRST_USE=1` the server writes `[trpc-first-use] <procedure>` to its own log the first time each process runs a procedure (`src/lib/telemetry/procedure-use.ts`). Only the name is logged. It is off by default and sends nothing anywhere.

To find procedures nobody calls, turn it on for at least 30 days, collect the names from the logs of every process and compare them with the router. Published extension, desktop and mobile versions call procedures that no code in this repository mentions, so never remove one based on a code search alone.

## Integrations you configure

These connect to a third party only when you set them up. They send data needed for the feature, not telemetry.

| Feature             | Goes to                                            | Turned on by                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email               | Resend, or your SMTP server                        | `RESEND_API_KEY`, or `SMTP_HOST`; with neither, skipped delivery is logged (`src/lib/email/transport.ts`)                                                                                              |
| File storage        | Your S3 endpoint                                   | `S3_ENDPOINT` and keys; `STORAGE_DRIVER=local` keeps files on disk (`src/lib/s3.ts`)                                                                                                              |
| AI features         | The provider you configure (OpenAI, Anthropic, Mistral, or your own Ollama) | Only after an organisation admin allows AI. `OPENAI_API_KEY` or `AI_PROVIDER`/`AI_BASE_URL`, or an organisation or user key and URL in settings (`src/lib/ai/client.ts`) |
| CVR lookup          | `cvrapi.dk`, or the service in `CVR_SERVICE_URL`   | Used when a user looks up a CVR number. With `CVR_SERVICE_API_KEY` set, only that service is asked (default URL `https://cvr.mahoje.dk`); without it, only `cvrapi.dk` (`src/lib/integrations/cvr.ts`) |
| Accounting          | Billy, Dinero, e-conomic, TimeOps                  | A user connects their own account                                                                                                                                                                 |
| Calendar            | Google Calendar, iCloud CalDAV                     | A user connects their own account; OAuth keys for Google                                                                                                                                          |
| Login providers     | Google, GitHub, Discord, Apple, Microsoft          | Their client ID and secret variables                                                                                                                                                              |
| Profile pictures    | Google, GitHub and Discord image servers           | Used when a signed-in user sees a picture from one of these login providers. The server fetches it (`/api/users/<id>/avatar`, `src/lib/avatar/load-avatar.ts`), so the browser does not contact them |
| Web push            | The browser vendor's push service                  | `NEXT_PUBLIC_VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`                                                                                                                                            |
| Mobile push         | Expo (`exp.host`)                                  | Used when a mobile device has registered a token (`src/lib/notifications/expo-push.ts`)                                                                                                           |
| Admin alerts        | A Discord webhook                                  | `ADMIN_DISCORD_WEBHOOK_URL` or the admin setting                                                                                                                                                  |
| Payments            | Stripe                                             | `STRIPE_SECRET_KEY`; without it, no call is made (`src/lib/stripe.ts`)                                                                                                                            |
| Alunta              | `app.alunta.com` (hard-coded)                      | `ALUNTA_API_KEY`; without it, no call is made (`src/lib/alunta.ts`)                                                                                                                               |
| Domain registration | Your Dokploy instance                              | `DOKPLOY_API_URL`, `DOKPLOY_API_TOKEN` and `DOKPLOY_APP_ID`; otherwise skipped (`src/lib/hosting/dokploy.ts`)                                                                                     |
| Outgoing webhooks   | URLs a user enters                                 | A user adds a webhook (`src/lib/webhooks/delivery.ts`)                                                                                                                                            |
| Chat notifications  | Teams, Slack or Discord webhook URLs a user enters | A user adds the webhook URL (`src/lib/integrations/notifications.ts`, `src/lib/notifications/discord.ts`)                                                                                         |
| Email inbox         | The IMAP server a user enters                      | A user connects a mailbox (`src/lib/services/imap-client.ts`)                                                                                                                                     |

## What Mahope Cloud uses

Mahope builds the hosted sites in `.github/workflows/docker-build.yml` with Umami and error reporting to Fejlspor (Mahope's self-hosted, Sentry-compatible error tracker in the EU). Self-hosted builds do not inherit these settings.

## If installation counts are ever added

None exist today. If opt-in installation statistics are added, the exact payload and a contact address will be listed here before the feature ships, and it will stay off unless you turn it on.
