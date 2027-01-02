# Versioning and releases

## What has a version

| Component                     | Version source                    | Tag                | Changelog                          |
| ----------------------------- | --------------------------------- | ------------------ | ---------------------------------- |
| Web app, API and Docker image | `package.json`                    | `vX.Y.Z`           | [CHANGELOG.md](../../CHANGELOG.md) |
| Browser extension             | `browser-extension/manifest.json` | `extension-vX.Y.Z` | `browser-extension/CHANGELOG.md`   |
| Desktop app                   | `desktop/` package metadata       | `desktop-vX.Y.Z`   | its own changelog                  |
| Mobile app                    | `mobile/` app config              | `mobile-vX.Y.Z`    | its own changelog                  |

The clients have their own version lines and release when they change, not with every web release. The extension continues its existing numbering (2.x).

TimeTrack Cloud runs released versions too: a merge to `main` builds an image but does not deploy, and production is updated by hand to the image of a released version (see [RELEASING.md](../RELEASING.md)). Cloud and self-hosted therefore share one version line.

## Semantic Versioning in 0.x

Versions follow [SemVer 2.0.0](https://semver.org/). The first public release was **0.33.0** (November 2026). Until 1.0.0:

- **0.MINOR** (0.1.0 to 0.2.0): new features, and breaking changes. A breaking change is anything that needs action from a self-hoster or an API user: a renamed or removed environment variable, a changed API response, a removed feature, a migration that changes existing data. Breaking changes are listed under `### Breaking` in the changelog, with a `### Migration` group in the same release that says exactly what to do.
- **0.x.PATCH** (0.1.0 to 0.1.1): safe to install without reading anything first. Every merged pull request is released as a patch (see [Automatic releases](#automatic-releases)), so a patch can have new features as well as fixes. It never has a breaking change, and an automatic one never has a new migration or a change to startup or the setup files. In a patch made by hand, `npm run release:check` rejects `Added` entries unless they start with `Cloud:` or `Website:` (a self-hosted instance never sees those), and a migration is only allowed if a fix needs it and it only adds.
- **Prereleases** (`0.2.0-rc.1`) are optional, for testing larger changes. They never get the `latest` Docker tag.

From 1.0.0 on, breaking changes raise MAJOR instead.

## Database migrations

- Migrations are forward-only. There are no down migrations.
- They run automatically at startup in the Docker setup (`MIGRATE_ON_START=1`), before the web server starts, see [Updating](../self-hosting.md#updating).
- You can upgrade from any earlier 0.x release straight to the newest; migrations run in order.
- Downgrading is not supported. Take a backup before upgrading and restore it to go back.
- Destructive changes (dropping or renaming a column or table) are spread over two minor releases: the first stops using the old column, the second removes it, and both are in the changelog.

## Docker tags

A release `v0.1.0` publishes:

| Tag      | Moves?                                  | Use                                  |
| -------- | --------------------------------------- | ------------------------------------ |
| `0.1.0`  | never                                   | exact pinning                        |
| `0.1`    | to each new `0.1.x` patch               | recommended: fixes without surprises |
| `latest` | to each new stable release, also minors | trying things out                    |

The full version also exists with a `v` in front (`v0.1.0`), so the name of the Git tag works too, from the first release after 0.41.0. The documentation and `scripts/install.sh` use the form without it.

Images are published to `ghcr.io/timewren/timewren` (and Docker Hub when configured) by `.github/workflows/image.yml` from a `v*` tag. Before the image gets any of these tags, `scripts/ci/upgrade-smoke.mjs` upgrades an instance of the previous release to it: sign-in, data, encrypted fields, a failing migration and a rollback must all work. If it fails, nothing is tagged. A release that rewrites one of the compared columns on purpose names it in `CHANGED_ON_PURPOSE` in that script.

## Client compatibility

- Each client release states the oldest web version it needs in its release notes, as `Requires TimeWren web 0.X.0 or later`, and in a table in its changelog.
- The web app keeps its API working for client versions released alongside the previous minor release. Removing support for an older client is a breaking change.
- A server can refuse outdated clients with `MIN_CLIENT_VERSIONS` (see `.env.example`).

## Automatic releases

A pull request merged in `timewren/timewren` is released by itself as the next patch, normally within a few minutes. `.github/workflows/release.yml` does it, with `scripts/release/auto.mjs`.

- **Version:** one patch above the highest version published anywhere (Git tags, GitHub releases, image tags). The version in `package.json` on `main` is not used for this.
- **Beside main:** the version and the changelog section are in a commit that only the tag points at. `main` keeps the last version from the source repository, and its entries stay under `[Unreleased]` until the next one. The release notes list only what the previous release did not have.
- **Contents:** everything on `main`, also synced changes that are not in a version yet.
- **No release:** when the merged pull requests only change documentation, tests, workflows, or the extension, desktop and mobile apps, which have their own versions. A sync without a merged pull request makes no release either.
- **Waits** while a version from the source repository is prepared or being published, and continues when it is out.
- **Stops with an error** when something has to be fixed first: a pull request merged without a green `Source checks` and `DCO`, or a red `main` (the newest finished `Source checks` there). It continues by itself when `main` is green again. Pull requests merged while `main` is red are not lost; they come in the next release.
- **Stops with an error** when a maintainer has to make the release, after it has run in production: a new `Breaking` entry, or a change since the last release outside the parts that are known to be safe (`needsMaintainer` in `scripts/release/auto-lib.mjs`). That is every migration, startup, backup and setup file, the files in `src/` they use, and anything new that is not on the list.
- **Half-made versions:** a run that failed halfway is completed under the same number by the next run, which `gh workflow run release.yml` starts. Images that are out are used again and not built anew.
- **Giving up on a version:** when a half-made version cannot be completed, make its GitHub release a prerelease: `gh release create vX.Y.Z --verify-tag --prerelease --title "vX.Y.Z (not released)" --notes "Replaced by the next version."` and start `release.yml`. The next version then has the same changes. Never delete or move the tag.
- **Older versions:** never run `Publish image` again for a version up to 0.49.0 after a newer one is out. Its workflow is the one from that tag, and it would move `latest` back.

**Before the merge**, `.github/workflows/prepare-release.yml` builds the images and tests the upgrade. The result is stored under the hash of the release's Git tree, which covers every file, the version and the date. After the merge the hash is calculated again from `main`, and the images are only used if it is the same; otherwise they are built again, which takes about six minutes longer. Artifacts from other workflows or from a fork's own runs are never used. For a pull request from a fork, a maintainer starts it after the review, right before the merge:

```bash
gh workflow run prepare-release.yml -f pr=12 -f head=<full SHA of the reviewed commit>
```

**Numbers from the source repository:** take the next minor, or a patch above the highest public version. `npm run release:check -- --public` refuses a number that is lower than the highest public version or that an automatic release has used.

Releases by hand still work as described below, and `X.Y` and `latest` only ever move to a higher version.

## Making a release

1. `npm run release:next` suggests the next version. It reads the `[Unreleased]` section of `CHANGELOG.md` and the Conventional Commit prefixes since the last tag (`--since <ref>` for another starting point). The bigger of the two wins: `Breaking` or `!` raises MINOR before 1.0.0; `Added`, `Changed`, `Deprecated`, `Removed` or `feat:` raise MINOR; `Fixed`, `Security` or `fix:` raise PATCH. It changes nothing.
2. Move the `[Unreleased]` entries into a new section `## [X.Y.Z] - YYYY-MM-DD` and leave an empty `## [Unreleased]` above it.
3. Set the version: `npm version X.Y.Z --no-git-tag-version`.
4. `npm run release:check` must pass: `package.json`, the newest dated changelog section and any `v*` tag on the commit must agree, sections must be dated and in order, and every `Breaking` group needs a `Migration` group. CI runs it on every pull request, and the image workflow runs it for the tag before building.
5. Commit, sync to `timewren/timewren`, tag the commit there with `vX.Y.Z` and push the tag. The image workflow tests the upgrade, publishes the Docker image, creates the GitHub release and installs it once with `scripts/install.sh`.
6. Check the release notes and post them in Discussions, Announcements. The notes come from `scripts/release/notes.mjs`: every changelog section since the previous GitHub release, with Breaking and Migration first. The installer and the update check in Admin → Settings follow the latest GitHub release, so a version without one is not offered to anyone. If the step failed, run the workflow again from the tag; an existing release is left alone.

## When 1.0.0

1.0.0 is released when all of these hold:

- **Stable interfaces:** the configuration variables, the API used by the clients and the MCP tools are documented, and changes to them follow a deprecation period of at least one minor release.
- **Tested upgrades:** CI upgrades a database with demo data from the first release of every previous minor to the new version, and backup and restore are tested.
- **Real use:** at least 10 self-hosted installations have run for 3 months or more without a critical bug (data loss, broken upgrade or security issue) in the newest minor release.
- **No open `priority: critical` issues**, and the self-hosting guide covers install, upgrade, backup and restore.
