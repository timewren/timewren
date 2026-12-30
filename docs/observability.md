# Observability

How failures and reports reach the operator. What leaves an installation is described in
[telemetry.md](telemetry.md).

## Error reporting (Fejlspor)

TimeTrack Cloud and timewren.com send error reports to **Fejlspor**, Mahope's own Sentry-compatible error tracker. It runs self-hosted in the EU (Hetzner) at `https://fejlspor.mahoje.dk`, project `timetrack`. The app uses the normal `@sentry/nextjs` and `@sentry/browser` SDKs; only the DSN decides where reports go. Self-hosted installs send nothing unless they set their own DSN ([telemetry.md](telemetry.md#error-reporting)).

### What is sent

Only errors. No tracing, no session replay, no client reports, no trace headers on outgoing calls.

Before anything leaves the app:

- `src/lib/sentry/data-collection.ts` turns off user info, cookies, request bodies, query parameters and local variables, and allows only four request headers (`host`, `rsc`, `next-action`, `next-router-state-tree`).
- `src/lib/sentry/id-only.ts` runs for every event from the web app and the server, feedback included: the user is sent as an internal id only, and contexts, tags, extra fields and breadcrumbs are cleaned. The browser extension has its own filter in `browser-extension/src/lib/sentry.ts`, without clicks and console lines.
- `src/lib/sentry/scrub-urls.ts` runs in `beforeSend` and `beforeBreadcrumb` in the browser, on the server and in the edge runtime, and once more right before an event of any type is sent. It removes query strings and fragments from the request URL, `Referer`, the transaction name, breadcrumbs (navigation, fetch, xhr), URLs inside error messages, stack frames that are not our own files, contexts, tags and extra fields, and replaces secret path segments (`/portal/t/<token>`, `/r/<token>`, data-export and reset-password links, and any long random segment) with `[Filtered]`. Fejlspor's own scrubbing removes IPs, cookies, auth headers, e-mails, card and CPR numbers, but free text such as `?q=Hansens VVS` and tokens in a path would survive it.
- The browser, the server and the edge runtime drop Drizzle's `params:` list from `Failed query` errors, the value Postgres rejected and e-mail addresses from messages, exception texts and breadcrumbs (`withRedactedText` in `src/lib/utils/sentry-filter.ts`, using `redactText` in `src/lib/utils/redact-error.ts`). The SQL is kept.
- The server and the edge runtime send no console breadcrumbs, because server log lines can contain customer data.
- Cron jobs record each failed item as `{ id, error }` (`cronFailure` in `src/lib/utils/sentry.ts`): the id is kept apart from the text, and the text is cleaned by `cronErrorText`, which runs both `redactText` and `scrubErrorText` (no bound query values, values Postgres rejected or e-mail addresses). The run log (`cron_job_logs.metadata.errors`) stores these objects; `captureCronErrors` reports the distinct texts as one error with no ids, and the console line for a failed item gets the same cleaned text.

Fejlspor keeps events for `RETENTION_DAYS` (90 days by default, see the Fejlspor README). The privacy pages state 90 days. On TimeTrack (`/privacy`, `/gdpr`, `/tillid`) the Fejlspor entry in the processor list and the retention line come from the `legalCopy` catalog (`src/i18n/messages/<da|en>/legalCopy.json`, listed through `src/lib/legal/sub-processors.ts`). Only the error-monitoring paragraph under section 4.1 on `/privacy` comes from `legalPages` (`legalPages.json`, read with `legalPagesT`). On TimeWren they live in `src/i18n/timewren-site/`. Change the text there, not in the page.

### What is not sent

Expected conditions are not errors and are filtered or answered before they reach error tracking:

- Browser noise: scripts from extensions and other origins, `Script error.`, extension runtime messages, Outlook Safe Links scanner rejections, aborted view transitions in background tabs (`src/lib/utils/sentry-filter.ts`, `src/lib/view-transition-guard.ts`), and handled tRPC rejections.
- Server-action POSTs, URL-encoded form POSTs to pages and broken `Next-Router-State-Tree` headers get a 400 in the middleware (`src/lib/next-request-guard.ts`). On `/api`, `/.well-known` and paths with a file extension, the two POST rules only apply when the request also has an `RSC` header, which is when Next.js would fail. The app has no server actions.
- Expected tRPC errors (4xx codes) are never reported; only `INTERNAL_SERVER_ERROR` and `TIMEOUT`.
- Stability-watch findings (`/api/cron/stability-watch`) are about single users' data, not code. They go to Discord and `/admin/stabilitet`. Only a detector that fails is reported ([runbook](runbooks/timer-fejlsoegning.md#alarmflow)).

### Configuration

| Variable | Where | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SENTRY_DSN` | Build argument (GitHub secret `NEXT_PUBLIC_SENTRY_DSN` → `docker-build.yml`) | Inlined at build time in browser, server and edge bundles. Changing it needs a new image (a release tag). |
| `NEXT_PUBLIC_SENTRY_RELEASE` | Set by CI | `timetrack@<version>-<sha>` |
| `SENTRY_URL` + `FEJLSPOR_AUTH_TOKEN` | `docker-build.yml`, BuildKit secret | Private source-map upload to Fejlspor. Optional. |

The browser posts directly to `https://fejlspor.mahoje.dk`, which the CSP `connect-src` allows (`src/lib/security-headers.ts`). The `/monitoring` tunnel from `withSentryConfig` only works for sentry.io DSNs and is not used by the browser client.

### Switching production to Fejlspor

1. Set the GitHub secret `NEXT_PUBLIC_SENTRY_DSN` on `mahope/timetrack` to the Fejlspor DSN of project `timetrack` (shown in Fejlspor). If Dokploy also has `NEXT_PUBLIC_SENTRY_DSN` in the app's environment, change it there too, so build and runtime agree.
2. Publish a release (`vX.Y.Z` tag, docs/RELEASING.md). The DSN only changes with a new build.
3. Check: in the app, run `setTimeout(() => { throw new Error("fejlspor-test") })` in the browser console (an error thrown directly in the console does not reach `window.onerror`), and confirm the event in Fejlspor under `timetrack` with the new release and no query string. For the server side, wait for the next real error or check that the project's event count rises.
4. When no events arrive in Sentry any more, remove `https://*.sentry.io` from the CSP and close the Sentry project.

## Error answers

An unexpected database or runtime error is answered with a fixed text and a
short error id. The same id is on the error report (tag `error_id`) and in the
server log.

## Feedback export

`GET /api/feedback/export` lists new bug reports and ideas as technical fields,
so an automation can open an issue for each without any user data leaving the
app. It is off unless `FEEDBACK_EXPORT_SECRET` is set (the route answers 404).
Send the secret as `Authorization: Bearer <secret>`.

```json
{
  "reports": [
    {
      "report": "1a2b3c4d",
      "type": "bug",
      "date": "2026-12-20",
      "brand": "timetrack",
      "appVersion": "0.40.1",
      "page": "/dashboard/invoices/:id",
      "browser": "Chrome",
      "errors": [{ "file": "/_next/static/chunks/a1.js", "line": 1, "col": 37768 }]
    }
  ]
}
```

The message, names, e-mail addresses, organisation, screenshot, element texts,
breadcrumbs, console messages and query strings are never included. The answer
is built from an allowlist (`src/lib/feedback/issue-export.ts`). Read the report
itself on `/admin/feedback?report=<number>`.

An automation should look for the report number in existing issues before it
creates one. Text written by a user should not steer an automated agent: let a
person add the description before the issue is handed to one.
