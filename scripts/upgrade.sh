#!/usr/bin/env bash
# Upgrades a TimeWren instance that runs the published image with Docker
# Compose. Run it in the directory with docker-compose.yml and .env:
#
#   curl -fsSL https://raw.githubusercontent.com/timewren/timewren/main/scripts/upgrade.sh | bash
#
# What it does:
#   1. Finds the current version and the one to upgrade to.
#   2. Downloads the stack files and images of the new version. Nothing on the
#      instance has changed until this has succeeded.
#   3. Takes a backup of the database, uploads and .env.
#   4. Switches to the new files and version, starts and waits for the app.
#   5. If the new version does not start and the database is still on the old
#      schema, puts the old files and version back and starts those.
#
# In .env only the TIMEWREN_VERSION line changes. A docker-compose.yml you have
# edited is never overwritten: the script stops, or keeps it with --keep-compose.
#
# Options:
#   --version VER    Release to upgrade to, e.g. 1.2.3 (default: latest release).
#   --dir PATH       Directory of the instance (default: current directory).
#   --keep-compose   Keep your own Compose files and only change the version.
#   --backup-dir DIR Where to write the backup (default: ./backups).
#   --no-backup      Skip the backup, when you have just taken one yourself.
#   --timeout SEC    How long to wait for the app (default 900).
#   -h, --help       Show this text.
#
# Guide: https://timewren.com/docs/operations/upgrading

set -euo pipefail

# The braces make bash read the whole script before it runs any of it. With
# "curl | bash" a broken download therefore does nothing, and stdin is free.
{
exec </dev/null

VERSION=""
DIR="$PWD"
KEEP_COMPOSE=0
BACKUP=1
BACKUP_DIR_ARG=""
TIMEOUT=900
RAW="https://raw.githubusercontent.com/timewren/timewren"

say() { printf '%s\n' "$*"; }
err() { printf 'Error: %s\n' "$*" >&2; }
die() { err "$*"; exit 1; }

usage() {
  say 'TimeWren upgrade: --version VERSION --dir PATH --keep-compose'
  say '  --backup-dir DIR --no-backup --timeout SEC --help'
  say 'Backs up, upgrades and goes back to the old version if the new one does not start.'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; DIR="$2"; shift 2 ;;
    --keep-compose) KEEP_COMPOSE=1; shift ;;
    --backup-dir) [ $# -ge 2 ] || die "--backup-dir needs a value"; BACKUP_DIR_ARG="$2"; shift 2 ;;
    --no-backup) BACKUP=0; shift ;;
    --timeout) [ $# -ge 2 ] || die "--timeout needs a value"; TIMEOUT="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
done
case "$TIMEOUT" in ''|*[!0-9]*) die "--timeout must be a number of seconds" ;; esac

# The Git tag is v1.2.3, the image tag 1.2.3. Versions here have no "v".
SEMVER='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
is_version() { [[ "$1" =~ $SEMVER ]]; }

cd "$DIR"
ROOT="$PWD"
[ -f docker-compose.yml ] && [ -f .env ] || die "No docker-compose.yml and .env in $ROOT. Run this in the directory of your instance, or pass --dir."
[ ! -f Dockerfile ] || [ ! -f package.json ] || die "$ROOT is a source checkout. Update it with: git pull && docker compose up -d --build"
for tool in docker curl; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done
docker info >/dev/null 2>&1 || die "Cannot reach the Docker daemon."

sql() { docker compose exec -T db psql -U timetrack -d timetrack -X -At -c "$1"; }

# --- 1. Versions --------------------------------------------------------------

[ -n "$(docker compose ps -q db)" ] || die "The database is not running. Start the instance first: docker compose up -d"

# The version the app really runs. Its image has APP_VERSION=1.2.3-<commit>.
app_id="$(docker compose ps -aq app | head -n 1)"
[ -n "$app_id" ] || die "There is no app container. Start the instance first: docker compose up -d"
CURRENT="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$app_id" | sed -n 's/^APP_VERSION=//p' | head -n 1)"
CURRENT="$(printf '%s' "$CURRENT" | sed -E 's/-[a-f0-9]{7}$//')"
is_version "$CURRENT" || die "Cannot tell which release this instance runs. Upgrade by hand: https://timewren.com/docs/operations/upgrading"

if [ -z "$VERSION" ]; then
  VERSION="$(curl -fsSL https://api.github.com/repos/timewren/timewren/releases/latest | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)" || true
  [ -n "$VERSION" ] || die "Cannot find the latest release. Pass --version, e.g. --version 1.2.3."
fi
VERSION="${VERSION#v}"
is_version "$VERSION" || die "--version must be a full version, e.g. 1.2.3"
if [ "$VERSION" = "$CURRENT" ]; then
  say "This instance already runs $CURRENT."
  exit 0
fi
core_current="${CURRENT%%-*}"
core_version="${VERSION%%-*}"
if [ "$core_current" != "$core_version" ] \
  && [ "$(printf '%s\n%s\n' "$core_current" "$core_version" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = "$core_version" ]; then
  die "$VERSION is older than $CURRENT. Going back needs the backup from before the upgrade: https://timewren.com/docs/operations/upgrading#rolling-back"
fi
say "Upgrading $ROOT from $CURRENT to $VERSION."

# --- 2. Download --------------------------------------------------------------

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/new" "$work/current" "$work/old" "$work/tools/lib"

fetch() { # <version> <path in repository> <target>
  curl -fsSL "$RAW/v$1/$2" -o "$3" || die "Could not download $2 for release $1. Check that it exists: https://github.com/timewren/timewren/tags. Nothing was changed."
}

FILES=(.env.example)
if [ "$KEEP_COMPOSE" -eq 0 ]; then
  FILES+=(docker-compose.yml)
  [ ! -f docker-compose.caddy.yml ] || FILES+=(docker-compose.caddy.yml)
fi
for file in "${FILES[@]}"; do
  fetch "$VERSION" "$file" "$work/new/$file"
  case "$file" in
    docker-compose*)
      cmp -s "$file" "$work/new/$file" && continue
      fetch "$CURRENT" "$file" "$work/current/$file"
      if ! cmp -s "$file" "$work/current/$file"; then
        err "$file differs from the one in release $CURRENT, so it is not replaced. Nothing was changed."
        say "  Your changes: diff <(curl -fsSL $RAW/v$CURRENT/$file) $file" >&2
        say "  Move them to docker-compose.override.yml, which Compose reads as well, and put the original file back." >&2
        say "  Or run again with --keep-compose to keep your file and only change the version." >&2
        exit 1
      fi
      ;;
  esac
done

say "Downloading the images."
TIMEWREN_VERSION="$VERSION" docker compose pull app cron \
  || die "Could not pull the images for $VERSION. Nothing was changed."

# --- 3. Backup ----------------------------------------------------------------

if [ "$BACKUP" -eq 1 ]; then
  for file in backup.sh lib/backup-common.sh; do
    fetch "$VERSION" "scripts/$file" "$work/tools/$file"
  done
  TIMETRACK_DIR="$ROOT" ENV_FILE="$ROOT/.env" bash "$work/tools/backup.sh" --out "${BACKUP_DIR_ARG:-$ROOT/backups}" \
    || die "The backup failed, so the upgrade stopped. Nothing was changed."
fi

# --- 4. Switch ----------------------------------------------------------------

migrations() { sql 'select count(*) from drizzle.__drizzle_migrations' 2>/dev/null || echo unknown; }

# Changes one line and keeps the file's mode and owner.
set_version() {
  if grep -q '^TIMEWREN_VERSION=' .env; then
    sed "s|^TIMEWREN_VERSION=.*|TIMEWREN_VERSION=$1|" .env > "$work/env"
  else
    { cat .env; [ -z "$(tail -c 1 .env)" ] || echo; echo "TIMEWREN_VERSION=$1"; } > "$work/env"
  fi
  cat "$work/env" > .env
  if [ -f .timewren-release ]; then printf '%s\n' "$1" > .timewren-release; fi
}

# The last result counts: an earlier attempt may have failed and been retried.
migration_failed() {
  docker compose logs --no-log-prefix app 2>/dev/null \
    | grep -E 'Starting TimeTrack|Migration exited with code|migrations completed successfully' \
    | tail -n 1 | grep -q 'exited with code'
}

# Starts the stack and waits for the app. A plain "up -d" would block without a
# limit until the app is healthy, because cron depends on it.
start_stack() {
  local deadline status cid
  deadline=$(( $(date +%s) + TIMEOUT ))
  docker compose stop cron >/dev/null 2>&1 || true
  docker compose up -d app || return 1
  while :; do
    cid="$(docker compose ps -aq app | head -n 1)"
    status="$(docker inspect -f '{{if and .State.Health (eq .State.Status "running")}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo unknown)"
    case "$status" in
      healthy) break ;;
      exited|dead|restarting) err "The app container is $status."; return 1 ;;
      # Not final while the container runs: a migration can take longer than the
      # health check allows. Only a failed one makes waiting pointless.
      unhealthy) ! migration_failed || break ;;
    esac
    if [ "$(date +%s)" -ge "$deadline" ]; then
      err "The app was not healthy after ${TIMEOUT}s (last status: $status). A large database can need a longer --timeout."
      return 1
    fi
    sleep 5
  done
  # A stack that sets MIGRATION_FAILURE=continue starts on the old schema.
  if migration_failed; then
    err "The app started, but a database migration failed."
    return 1
  fi
  docker compose up -d
}

old_env="$work/old/env"
umask 077
cp .env "$old_env"
[ ! -f .timewren-release ] || cp .timewren-release "$work/old/release"
for file in "${FILES[@]}"; do
  [ ! -f "$file" ] || cp "$file" "$work/old/$file"
done
migrations_before="$(migrations)"

put_back() {
  for file in "${FILES[@]}"; do
    [ ! -f "$work/old/$file" ] || cat "$work/old/$file" > "$file"
  done
  cat "$old_env" > .env
  [ ! -f "$work/old/release" ] || cat "$work/old/release" > .timewren-release
}
# Ctrl-C between the first changed file and .env must not leave a mix.
trap 'put_back; rm -rf "$work"; exit 130' INT TERM
for file in "${FILES[@]}"; do
  cat "$work/new/$file" > "$file"
done
set_version "$VERSION"
trap - INT TERM

say "Starting $VERSION (waiting up to ${TIMEOUT}s)."
if start_stack; then
  say ""
  say "TimeWren runs $VERSION. Database migrations: $migrations_before before, $(migrations) now."
  say "Compare .env.example with your .env to see new settings."
  exit 0
fi

# --- 5. Go back ---------------------------------------------------------------

say "" >&2
say "Last lines from the app:" >&2
docker compose logs --no-log-prefix --tail 200 app 2>/dev/null | grep -E '❌|🔒|🚨' | cut -c1-300 | tail -n 10 >&2 || true

# The app may still be migrating. Stop it and close its database sessions, so the
# count below is final and no lock is left for the version that starts next.
docker compose stop app >/dev/null 2>&1 \
  || die "Could not stop the app, so $CURRENT was not started again. See: docker compose ps"
sql "select pg_terminate_backend(pid, 10000) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'" >/dev/null 2>&1 || true

if [ "$migrations_before" = unknown ] || [ "$(migrations)" != "$migrations_before" ]; then
  err "$VERSION did not start, and the database has already been upgraded, so $CURRENT was not started again."
  say "  See the whole log: docker compose logs app" >&2
  say "  Try again when the cause is fixed: docker compose up -d" >&2
  say "  Or go back with the backup: https://timewren.com/docs/operations/upgrading#rolling-back" >&2
  exit 1
fi

say "The database is still on the schema of $CURRENT. Going back." >&2
put_back
if start_stack; then
  err "The upgrade to $VERSION failed. $CURRENT runs again with your data as it was."
else
  err "The upgrade to $VERSION failed, and $CURRENT did not start either. See: docker compose logs app"
fi
exit 1
}
