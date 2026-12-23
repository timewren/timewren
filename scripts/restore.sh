#!/usr/bin/env bash
#
# Restore a backup made by scripts/backup.sh into a TimeTrack stack with the
# same .env (same ENCRYPTION_KEY): a fresh stack, or one you are rolling back.
#
# The dump is restored into a new, empty database and compared with the row
# counts recorded at backup time. Only then does it take the place of the
# current database, so the result is exactly the backup, or nothing changes.
# The replaced database is kept under another name until you remove it.
#
# Usage:
#   scripts/restore.sh [--yes] [--skip-start] [--force] BACKUP_DIR
#
#   --yes         Do not ask for confirmation (the database is replaced).
#   --skip-start  Leave app and cron stopped afterwards.
#   --force       Restore over a storage volume that already has files, as in a
#                 rollback. Files not in the backup stay behind, unused; without
#                 it the restore stops.
#
# Environment: TIMETRACK_DIR (stack directory), ENV_FILE, COMPOSE_PROJECT_NAME.
# Exit code is non-zero if any table's row count differs from the backup.
# Nothing secret is printed.

set -euo pipefail
# shellcheck source=lib/backup-common.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"

ASSUME_YES=0
START_APP=1
FORCE=0
BACKUP=""

while [ $# -gt 0 ]; do
  case "$1" in
    --yes)
      ASSUME_YES=1
      shift
      ;;
    --skip-start)
      START_APP=0
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h | --help)
      sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*) tt_die "unknown argument: $1 (see --help)" ;;
    *)
      [ -z "$BACKUP" ] || tt_die "only one backup directory can be given"
      BACKUP="$1"
      shift
      ;;
  esac
done

[ -n "$BACKUP" ] || tt_die "usage: scripts/restore.sh [--yes] [--skip-start] [--force] BACKUP_DIR"
[ -d "$BACKUP" ] || tt_die "backup directory not found: $BACKUP"
BACKUP="$(cd "$BACKUP" && pwd)"
for f in db.dump storage.tgz rowcounts.tsv SHA256SUMS; do
  [ -f "$BACKUP/$f" ] || tt_die "backup is incomplete: $f is missing in $BACKUP"
done

tt_require docker
[ -f "$ENV_FILE" ] || tt_die "env file not found: $ENV_FILE (restore it from the backup first: cp $BACKUP/env $ENV_FILE)"

tt_log "Verifying checksums"
(cd "$BACKUP" && tt_sha256 -c SHA256SUMS >/dev/null) || tt_die "checksum mismatch: the backup is damaged"

# Compare ENCRYPTION_KEY with the copy in the backup, by hash, never by value.
if [ -f "$BACKUP/env" ]; then
  current="$(tt_env_value "$ENV_FILE" ENCRYPTION_KEY || true)"
  saved="$(tt_env_value "$BACKUP/env" ENCRYPTION_KEY || true)"
  if [ -z "$current" ]; then
    tt_die "ENCRYPTION_KEY is missing in $ENV_FILE; encrypted fields would be unreadable"
  elif [ "$(printf '%s' "$current" | tt_sha256 | cut -d' ' -f1)" != "$(printf '%s' "$saved" | tt_sha256 | cut -d' ' -f1)" ]; then
    tt_die "ENCRYPTION_KEY in $ENV_FILE differs from the one in the backup; encrypted fields would be unreadable. Use the backup's env file."
  fi
else
  [ -n "$(tt_env_value "$ENV_FILE" ENCRYPTION_KEY || true)" ] ||
    tt_die "ENCRYPTION_KEY is missing in $ENV_FILE and the backup has no env copy"
  tt_warn "backup has no env copy: make sure ENCRYPTION_KEY is the one used when it was taken"
fi

# The storage restore extracts on top of the volume, so require it to be empty
# or missing; otherwise leftovers would make the result differ from the backup.
STORAGE_VOLUME="$(tt_storage_volume)"
if [ "$FORCE" != 1 ] && docker volume inspect "$STORAGE_VOLUME" >/dev/null 2>&1; then
  if [ -n "$(docker run --rm -v "$STORAGE_VOLUME":/data:ro "$HELPER_IMAGE" ls -A /data)" ]; then
    tt_die "storage volume '$STORAGE_VOLUME' is not empty. To roll this stack back to the backup, pass --force: files that are not in the backup are kept. Otherwise restore into a fresh stack."
  fi
fi

tt_log ""
tt_log "This replaces the database '$DB_NAME' of project '$(tt_project)' with backup"
tt_log "$(basename "$BACKUP") and extracts its files into the volume '$STORAGE_VOLUME'."
if [ "$ASSUME_YES" != 1 ]; then
  [ -t 0 ] || tt_die "not a terminal: pass --yes to confirm"
  read -r -p "Type 'yes' to continue: " answer
  [ "$answer" = "yes" ] || {
    tt_log "Aborted."
    exit 1
  }
fi

tt_log "[1/5] Starting database"
tt_dc up -d --wait "$DB_SERVICE" >/dev/null
tt_wait_db

STAMP="$(date +%Y%m%d%H%M%S)"
NEW_DB="${DB_NAME}_restore_$STAMP"
OLD_DB="${DB_NAME}_before_$STAMP"

# The current database stays until the end, so there must be room for a second
# one. Its size is the best estimate; a dump is compressed about five times.
NEED_KB="$(tt_psql -At -c "SELECT pg_database_size(current_database()) / 1024")"
DUMP_KB=$(($(wc -c <"$BACKUP/db.dump") * 5 / 1024))
[ "$DUMP_KB" -le "$NEED_KB" ] || NEED_KB="$DUMP_KB"
FREE_KB="$(tt_dc exec -T "$DB_SERVICE" sh -c 'df -Pk "$PGDATA"' | awk 'NR == 2 { print $4 }')"
if [ "$FREE_KB" -lt "$NEED_KB" ]; then
  tt_die "not enough disk space for a second copy of the database: about $((NEED_KB / 1024)) MB needed, $((FREE_KB / 1024)) MB free. Nothing was changed."
fi

ACTUAL="$(mktemp)"
cleanup() {
  rm -f "$ACTUAL"
  tt_dc exec -T "$DB_SERVICE" dropdb -U "$DB_USER" --if-exists "$NEW_DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

tt_log "[2/5] Restoring into a new database"
tt_dc exec -T "$DB_SERVICE" createdb -U "$DB_USER" "$NEW_DB"
tt_dc exec -T "$DB_SERVICE" pg_restore -U "$DB_USER" -d "$NEW_DB" --no-owner --exit-on-error <"$BACKUP/db.dump" ||
  tt_die "the dump could not be restored. The current database is unchanged."

tt_log "[3/5] Comparing row counts with the backup"
TT_PSQL_DB="$NEW_DB" tt_row_counts >"$ACTUAL"
if diff -u "$BACKUP/rowcounts.tsv" "$ACTUAL" >/dev/null; then
  TABLES="$(wc -l <"$ACTUAL" | tr -d ' ')"
  tt_log "OK: all $TABLES tables have the same row counts as the backup."
else
  tt_warn "row counts differ from the backup (- backup, + restored):"
  diff -u "$BACKUP/rowcounts.tsv" "$ACTUAL" >&2 || true
  tt_die "restore verification failed. The current database is unchanged."
fi

tt_log "[4/5] Restoring storage volume"
# Stopped from here on, so the app does not write while files and database change.
tt_dc stop app cron >/dev/null 2>&1 || true
docker volume create "$STORAGE_VOLUME" >/dev/null
docker run --rm -v "$STORAGE_VOLUME":/data -v "$BACKUP":/backup:ro "$HELPER_IMAGE" \
  sh -c "tar xzf /backup/storage.tgz -C /data && chown -R $APP_UID_GID /data" ||
  tt_die "the files could not be restored completely. The current database is unchanged, but files that are also in the backup may have been replaced. Fix the cause and run the restore again."

tt_log "[5/5] Switching to the restored database"
CURRENT_TABLES="$(tt_psql -At -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
# Both renames happen, or neither.
TT_PSQL_DB=postgres tt_psql >/dev/null <<SQL ||
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$DB_NAME', '$NEW_DB');
BEGIN;
ALTER DATABASE "$DB_NAME" RENAME TO "$OLD_DB";
ALTER DATABASE "$NEW_DB" RENAME TO "$DB_NAME";
COMMIT;
SQL
  tt_die "could not switch databases. The current database is unchanged, but files that are also in the backup have been replaced. Run the restore again, or start the app with: docker compose up -d"
if [ "$CURRENT_TABLES" = 0 ]; then
  tt_dc exec -T "$DB_SERVICE" dropdb -U "$DB_USER" "$OLD_DB"
else
  tt_log "The replaced database is kept as '$OLD_DB'. When everything works, remove it with:"
  tt_log "  docker compose exec db dropdb -U $DB_USER $OLD_DB"
fi

if [ "$START_APP" = 1 ]; then
  tt_log "Starting the full stack"
  tt_dc up -d >/dev/null
fi
tt_log "Restore complete."
