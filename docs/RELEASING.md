# Releasing

Production follows released versions, not `main`.

- Merge to `main`: pushes `:main` and `:<sha>` and smoke-tests the image. No
  deploy.
- Tag `vX.Y.Z`: pushes `:<sha>` and smoke-tests the image. When every check is
  green, the same image gets `:vX.Y.Z`, `:X.Y` and `:latest`. Then it deploys
  production (Dokploy redeploys `:latest`, plus the cron sidecar) and verifies
  it.

The same tags exist for `ghcr.io/mahope/timetrack-cron` (`:vX.Y.Z`, `:latest`, `:main`, `:<sha>`).

`:latest` only moves when a release has passed the checks and the smoke test, so
a production restart never picks up unreleased or rejected code.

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
   no release tag moves and nothing is deployed. Then `Publish release tags` tags
   the tested image, and the run deploys it. The
   `Verify release` job then waits up to 12 minutes for production's
   `/api/health` to answer 200 with `version` equal to
   `<version>-<short sha>`, and requires that for 3 minutes in a row, longer
   than Swarm's 120 s rollback window. The run is green only after that. If it
   is red, production may still run the previous version or have been rolled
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
database and the core flow only: not an upgrade of existing data, invoicing,
prepaid hours, the client portal or integrations, and not TimeWren sign-up.

## Rollback

`Verify release` failed: compare `version` on `/api/health` with the tag. If
it is the previous version and healthy, Swarm has already rolled back; fix the
cause and release a new patch. If the new version is serving but unhealthy or
broken, roll back by hand. The same check runs from a checkout:

```bash
npm run release:verify -- --url https://app.example.com/api/health --expect 0.41.0-abc1234
```

To roll back, point the Dokploy production app (and the cron sidecar) at the previous
version's image, for example `ghcr.io/mahope/timetrack:v0.31.0`, and redeploy.
A migration is not rolled back automatically, which is why migrations between
releases are expand-only. The older version stays healthy on the newer schema.
Sign-ups that wait for the email address to be confirmed are completed by the
newer version, so follow a rollback with a new release.

**Paused emails come back in older versions.** The pause is in the code, so an
older image sends these emails again, whatever `WIN_BACK_EMAILS_FROM` says:

| Rolled back to | Sends again |
| --- | --- |
| 0.45.0 | the reminder after 14 days without activity (`inactivity-check`) |
| 0.44.2 or older | the same reminder, and the emails after 30 and 60 days (`drip-emails`) |

Prefer a new patch release. If you must roll back that far, stop both jobs
first: remove the `drip-emails` and `inactivity-check` lines from
`cron/entrypoint.sh` and deploy the cron sidecar from that, or stop the sidecar,
which stops every other job too. Start them again only after a version with the
pause is running. While `drip-emails` is stopped, new users do not get the
reminder to confirm their email address. Swarm can also roll back by itself to
the version that ran before; check `version` on `/api/health` after every
release.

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
