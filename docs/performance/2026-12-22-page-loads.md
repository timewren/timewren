# Page loads, December 2026

Before is `1d1c9798c`, after is `bd66a0fe8`. Local
production builds, PostgreSQL 18, 20,080 time entries, 301 invoices and 102
projects in the organisation (`scripts/perf/seed-perf.ts`, scaled up). Sizes,
counts and layout shift do not depend on the machine; milliseconds do.

## JavaScript, first load (KiB gzip)

| Routes | Before | After |
| --- | ---: | ---: |
| Dashboard, median of 117 | 651.3 | 387.5 |
| Admin, median of 30 | 602.9 | 339.1 |
| Portal, median of 6 | 533.9 | 270.5 |
| `/contact` | 570.2 | 306.8 |
| `/minutter-til-timer` | 529.8 | 266.4 |

The browser gets the helper texts of its own language only
(`src/i18n/text-catalogs/`, [i18n README](../i18n/README.md)).
`npm run check:first-load` guards the sizes ([ci.md](../ci.md)).

## Pages

| What | Before | After |
| --- | ---: | ---: |
| Dashboard HTML, KB gzip (raw) | 176 (608) | 145 (502) |
| Fonts on Danish pages, KB | 88.7 | 45.8 |
| Heading font on timewren.com | 2 downloads of the .ttf | 1 file, 75.5 KB |
| Invoice list with 301 invoices, DOM nodes | 9,592 | 1,510 |
| Layout shift, Home / Overview / client page | 0.694 / 0.034 / 0.394 | 0.002 / 0.002 / 0.002 |
| Layout shift, new trial account, 15 entries today | 0.495 / 0.021 / 0.361 | 0.001 / 0.001 / 0.001 |
| Queries refetched after ticking off a task on Overview | 40 | 4 |

With `DASHBOARD_SERVER_SHELL=1` (off by default, [SETUP.MD](../SETUP.MD)) the
invoice list was visible after 897 ms instead of 1,379 ms at 150 ms round trip
(median of 8).

## Server

| Call | Before | After |
| --- | ---: | ---: |
| `reports.getReportData`, web page | 1,230 KB, 118 ms | 88 KB, 63 ms |
| `reports.getReportData`, REST and apps | 1,230 KB, 118 ms | 1,230 KB, 51 ms |
| `projects.list`, web pickers | 158 KB | 34.5 KB |
| Uninvoiced time on the invoice page, dialog closed | 1 call | 0 calls |
| Google Calendar sync of 200 events, reads | 200 | 1 |

SQL statements per mail job with 200 idle users and 5 active ones. An idle
user now costs none; what is left is the active ones.

| Job | Before | After |
| --- | ---: | ---: |
| `drip-emails` | 1,029 | 32 |
| `inactivity-check` | 1,020 | 13 |
| `monthly-summary` | 1,445 | 43 |
| `weekly-summary` | 630 | 31 |
| `unbilled-reminder` | 625 | 28 |
| `daily-digest` | 1,208 | 9 |
| `deadline-alerts` | 1,007 | 8 |

`src/app/api/cron/route-candidates.integration.test.ts` runs each job with and
without the selection and compares every mail and message.
