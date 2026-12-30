# Releasing

Production follows released versions, not `main`.

- Merge to `main`: pushes `:main` and `:<sha>` and smoke-tests the image. No
  deploy.
- Tag `vX.Y.Z`: pushes `:<sha>` and smoke-tests the image. When every check is
  green, the same image gets `:vX.Y.Z`, `:X.Y` and `:latest`.
- Production changes only when somebody deploys it in Dokploy, see
  [Deploying production](#deploying-production). Never wait for it to happen by
  itself.

The same tags exist for `ghcr.io/mahope/timetrack-cron` (`:vX.Y.Z`, `:latest`, `:main`, `:<sha>`).

`:latest` only moves when a release has passed the checks and the smoke test, so
it never points at unreleased or rejected code.

## Deploying production

Autodeploy is off for the app and the cron sidecar, and it stays off, also after
a release, until the maintainer decides otherwise. A merge, a tag or a new image
does not put a new version in production.

1. Take the database backup, and wait until it has finished. The app goes
   through the database when it starts and can end up waiting for a backup that
   is still running.
2. In Dokploy, set the app's Docker image to the exact image that passed the
   checks, with its full digest (`<image>@sha256:<64 characters>`), not a tag.
   Change nothing else. Press Save, and then Deploy.
3. Wait until `/api/health` answers 200 with the new `version` and
   `checks.schema.status` `ok`. The previous version keeps running until the new
   one is healthy. If it does not get healthy, Swarm keeps the previous one.
   One good answer is not enough: Swarm can still roll back for 120 seconds. Run
   `npm run release:verify` with the new version (see "Rollback" for an example).
   It is done when every answer has been good for 3 minutes in a row.
4. Leave the cron sidecar alone unless its image has changed.

The `Deploy` job in `ci.yml` does not use the Autodeploy setting. On a release
tag it asks Dokploy to deploy the app and the cron sidecar again with the images
that are set there. With a digest, that is the same version once more. Do not
rely on it to release anything, and do not push a tag at a time when neither may
restart.

## Version numbers

Semantic versioning, one version line for TimeTrack Cloud and self-hosted
TimeWren ([oss/versioning.md](oss/versioning.md)). It continues from the last
published release of this repository (v0.30.0), so the first versioned
release is v0.31.0. Never reuse or go below a published version.

- `PATCH` (0.31.1): fixes only, for self-hosters. `Added` entries must be marked `Cloud:` or `Website:`
  (`npm run release:check` checks it).
- `MINOR` (0.32.0): new features, or a migration.
- `MAJOR`: reserved for 1.0.

The version lives in `package.json`. The release workflow fails if the tag and
`package.json` disagree. The image is built with
`APP_VERSION=<version>-<short sha>`. The server reads it at runtime and writes
it on `<html data-app-version>`, where the feedback panel and the "new version,
reload" prompt read it.

## Cutting a release

1. Make sure `main` is green (CI/CD on the last merge).
2. Take a database backup on the production server. Do it before step 3, which
   can already migrate the production database.
3. Point beta at `main` and smoke-test it. Beta shares the production
   database, so migrations on `main` must be expand-only; CI checks it (see
   "Expand-only migrations"). Beta normally runs with `MIGRATE_ON_START=0`. If
   `main` has migrations that production has not run, `/api/health` then
   answers 503 (`schema: behind`) and Swarm rolls beta back, so let beta run
   them:

   1. Set `MIGRATE_ON_START=1` on the beta app in Dokploy and deploy it.
   2. Check that beta's `/api/health` answers 200 with `checks.schema.status`
      `ok`, and that `version` is the full commit SHA of `main`
      (`git fetch origin && git rev-parse origin/main`); only release images
      use `<version>-<short sha>`. After a rollback the old version answers,
      and it can be healthy too.
   3. Set `MIGRATE_ON_START` back to `0`, also if the deploy failed. It takes
      effect on the next deploy.
   4. Smoke-test beta.

   The running production version keeps working on the migrated database. A
   migration that fails on real data stops beta, not production: fix it on
   `main`, then take a new backup and repeat this step before you tag.

   Until production is deployed, the hourly `migration-drift` job sees a
   database ahead of the running image. It only logs that for the first 24
   hours. After that it posts a calm notice in Discord at most once every 24
   hours: deploy the release, or check whether an old container is still
   running. A red alarm means that the database is behind the code or could not
   be read, and is never expected here.
4. In a PR (`chore: Release vX.Y.Z`): move the `[Unreleased]` entries of
   `CHANGELOG.md` into `## [X.Y.Z] - YYYY-MM-DD`, run
   `npm version X.Y.Z --no-git-tag-version`, and check with
   `npm run release:check` (see [oss/versioning.md](oss/versioning.md)). Merge it.
5. Tag the merge commit and push the tag:

   ```bash
   git fetch origin
   git tag -a vX.Y.Z origin/main -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

6. CI/CD runs checks, model tests and the build. The `Smoke test` job starts
   the published image on an empty PostgreSQL 18 and goes through sign-up,
   sign-in, client, project and time entry in a browser. If any of them fails,
   no release tag moves. Then `Publish release tags` tags the tested image.
   Somebody has to put it in production, see
   [Deploying production](#deploying-production). The
   `Verify release` job waits up to 12 minutes for production's
   `/api/health` to answer 200 with `version` equal to
   `<version>-<short sha>`, and requires that for 3 minutes in a row, longer
   than Swarm's 120 s rollback window. The run is green only after that. If it
   is red, the new version may not have been deployed yet, or it was rolled
   back: read the last answer in the job log, then see "Rollback". The job only
   reads; it never rolls back by itself. Check by hand that the error tracker
   shows no new errors.
7. Draft the GitHub release notes and the in-app "Nyhed". Both are published
   by the maintainer. In the public repository the image workflow creates the
   GitHub release itself ([oss/versioning.md](oss/versioning.md)).
8. Check within the hour that `vX.Y.Z` has reached the public repository. If the
   sync stopped, the message in Discord names the cause
   ([open-source-export.md](open-source-export.md), "Automatic sync").

Re-running a release: `gh workflow run ci.yml --ref vX.Y.Z`.

## Expand-only migrations

The previous release keeps running on a migrated database: beta shares the
production database, and a rollback does not undo migrations.
`node scripts/check-migration-safety.mjs` therefore rejects every new migration
(after `0176`) that can break it. It is part of `npm run check` and of the
checks that gate both pull requests and the deploy.

Rejected on tables that exist before the migration:

- any `DROP`, `RENAME` or `SET SCHEMA`, also of indexes and constraints
- a changed column type, `SET NOT NULL`, `SET DEFAULT` and `DROP DEFAULT`
  (`SET DEFAULT` is fine on a column added in the same file)
- a `NOT NULL` column without a default
- a new unique, check, foreign key, primary key or exclusion rule, unless it
  depends on a nullable column added in the same file. A check must also accept
  the NULL that the previous release leaves in that column, so
  `CHECK (a IS NOT NULL)` is rejected. `CHECK (a IS NULL OR ...)` always passes

Change a column in two releases instead. First add the new column and write
both (expand). When that release is out and no older version will be rolled back
to, remove the old one (contract) with a note directly above the statement:

```sql
-- migration-lint: contract v0.41.0 the code stopped using old_name
ALTER TABLE clients DROP COLUMN old_name;
```

The version must be a released one in `CHANGELOG.md`. Rolling back past it is
not possible afterwards. A note does not open a `NOT NULL` column without a
default: add it as nullable or with a default.

Data changes (`UPDATE`, `DELETE`, `TRUNCATE`, `ON CONFLICT DO UPDATE`), SQL built
with `EXECUTE` and statements the check does not know need a review note. It
does not open the rules above:

```sql
-- migration-lint: reviewed fills only the new column, 0 rows in production
UPDATE clients SET new_name = old_name WHERE new_name IS NULL;
```

The check reads text, not the database. It does not see how long an index build
locks a table, what a function body does, or that a column added with
`IF NOT EXISTS` was already there. It also accepts `SET DEFAULT` on a column
added in the same file after a foreign key, check or unique rule on that column.
The previous release's inserts then get the default, so check by hand that it
satisfies the rule.

## Smoke test

`scripts/e2e/release-smoke.sh <image>` runs the same test locally (Docker,
`npm ci` and a Chromium for Playwright). It takes about a minute, uses free
ports and throwaway containers, and needs no secrets. It covers an empty
database, the core flow and attendance only: not an upgrade of existing data,
invoicing, prepaid hours, the client portal or integrations, and not TimeWren
sign-up.

## Rollback

`Verify release` failed: compare `version` on `/api/health` with the tag. If
it is the previous version and healthy, Swarm has already rolled back; fix the
cause and release a new patch. If the new version is serving but unhealthy or
broken, roll back by hand. The same check runs from a checkout:

```bash
npm run release:verify -- --url https://app.example.com/api/health --expect 0.41.0-abc1234
```

If the older version is in the table under "Paused emails come back in older
versions" below, follow the steps there instead. Otherwise point the Dokploy
production app and the cron sidecar at the previous version's images, for example
`ghcr.io/mahope/timetrack:v0.31.0` and `ghcr.io/mahope/timetrack-cron:v0.31.0`,
and press Deploy. The next release is set by hand too.
A migration is not rolled back automatically, which is why migrations between
releases are expand-only. The older version stays healthy on the newer schema.
Sign-ups that wait for the email address to be confirmed are completed by the
newer version, so follow a rollback with a new release.

**Paused emails come back in older versions.** The pause is in the code, so an
older image sends these emails again, whatever `WIN_BACK_EMAILS_FROM` says:

| Rolled back to | Sends again |
| --- | --- |
| 0.46.1 or older | help to get started to accounts of 45 days or more, tips about features to people who have not turned them on, and one more email before a trial ends (all `drip-emails`) |
| 0.45.0 | the reminder after 14 days without activity (`inactivity-check`) |
| 0.44.2 or older | the same reminder, and the emails after 30 and 60 days (`drip-emails`) |

In 0.46.1 and older, an announcement from the admin panel also goes to everyone
who has not unsubscribed. Do not send any while such a version is running.

Versions without `FIRST_PAYMENT_NOTICE_FROM` (0.47.0 and older) never send the
notices before a first payment. While they run, customers with a chosen plan get
the single `drip-emails` reminder instead, also those who already got a notice.

Prefer a new patch release. If you must roll back that far:

1. Press Stop on the cron sidecar in Dokploy, and check that it has no running
   container. Every scheduled job stops at once.
2. Point the app at the older image by hand and redeploy only the app. Do not
   redeploy, reload or start the sidecar, and do not re-run the older release in
   GitHub Actions: that starts the sidecar again, and its schedule contains both
   jobs.
3. Before you release a new version with the pause, set the app's image back to
   `ghcr.io/mahope/timetrack:latest`, but do not redeploy. Otherwise the release
   flow redeploys the older app and starts the sidecar on top of it.
4. Release, but do not push the tag between 8:00 and 10:15 Danish time: these
   emails are sent at 9 and 10, and the build takes up to half an hour. The flow
   starts the sidecar again without waiting for the new app. If
   `Verify release` fails, or `version` on `/api/health` is still the older one,
   press Stop on the sidecar again at once.

The order was tried on 26 December 2026 in Dokploy 0.32.0 with dummy services.

There is no switch for a single job, so everything in
[cron-jobs.md](cron-jobs.md) stops meanwhile: invoice reminders, reports,
imports, calendar sync and the clean-up of running timers. A daily or monthly
job whose time passes is not run later, so check the list and run it by hand.
New users get no reminder to confirm their email address and no welcome email
that was still waiting, and nobody is told that a trial is ending. The stability
watch runs from the sidecar too, so it is silent, and may report jobs as stale
(`cron_stale`) once the sidecar runs again.

Swarm can also roll back by itself to the version that ran before; check
`version` on `/api/health` after every release.

A release whose migration fails does not replace the running version:
`/api/health` answers 503 (`schema: behind`) while the database lacks a
migration the image was built with, and Swarm rolls the update back.

The check looks for every migration from `0160` on, not only the newest. Drizzle
runs only migrations with a newer timestamp than the newest recorded one, so
when a branch with a newer migration has run on the shared database first, an
older one is skipped. Restarting does not help then: give the skipped migration
a new timestamp in `drizzle/meta/_journal.json`, later than the newest recorded
one (entries after it must still increase), and release again. It must be
idempotent, because other databases then run it a second time.

## Source maps

Only tag builds get the upload token. Fejlspor deletes maps after 7 days, except
those of the 3 newest builds that sent any, so uploads from main could push out
those of the version in production. A main build therefore runs without `withSentryConfig`
(`next.config.ts`), and an error from an unreleased `:main` image has an
untranslated stack trace.

Tag builds in `mahope/timetrack` check that the release can be debugged:

1. Before the build: the GitHub secret `FEJLSPOR_AUTH_TOKEN` (project write
   token for `timetrack`) must not be empty. Nothing is pushed otherwise.
2. After the upload: `releases/verify` in Fejlspor must answer `ok` for the
   exact release name. It uses `FEJLSPOR_READ_TOKEN` when set, else the write
   token. A failure prints the reason code (for example `no_source_maps`) and
   stops the workflow before deploy.

The check in step 2 runs after the app image is pushed as `:<sha>`. When it
fails, no release tag moves: `:latest` still points at the previous version and
nothing is deployed.

For an urgent release, set the repository variable `SKIP_SOURCE_MAP_CHECK` to
`true`, release, and remove the variable again.
