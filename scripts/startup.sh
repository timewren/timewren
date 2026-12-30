#!/bin/sh
# Startup script for TimeTrack production
# Runs database migrations before starting the app

echo "🚀 Starting TimeTrack..."

# Check if required environment variables are set
echo "📊 Checking environment variables..."
if [ -z "$DATABASE_URL" ]; then
  echo "❌ ERROR: DATABASE_URL is not set!"
  exit 1
fi

if [ -z "$BETTER_AUTH_SECRET" ]; then
  echo "❌ ERROR: BETTER_AUTH_SECRET is not set!"
  exit 1
fi

if [ -z "$NEXT_PUBLIC_APP_URL" ]; then
  echo "⚠️  Warning: NEXT_PUBLIC_APP_URL is not set, using default"
fi

# Not fatal: an instance without encrypted data works without it.
if ! printf '%s' "$ENCRYPTION_KEY" | grep -Eqx '[0-9a-fA-F]{64}'; then
  echo "⚠️  Warning: ENCRYPTION_KEY must be exactly 64 hex characters. Until it is,"
  echo "   integrations and other encrypted settings cannot be saved or read."
fi

echo "✅ Environment variables are set"

# Optionally run database migrations (default: off)
if [ "$MIGRATE_ON_START" = "1" ]; then
  echo "🔄 Running database migrations..."
  # Bundled migrate-safe.ts (scripts/build-runtime-scripts.mjs, #1356): the
  # image has neither tsx nor npm. Outside the image fall back to npm.
  MIGRATE_BUNDLE=scripts/runtime/migrate-safe.mjs
  echo "📍 Migration script: $MIGRATE_BUNDLE"

  # tee shows the output while the migration runs and keeps a copy, so a failure
  # can be sent to Discord with the actual error attached. A pipe has the exit
  # code of its last command, so the migration's own code goes through a file.
  TMP="${TMPDIR:-/tmp}"
  MIGRATE_LOG="$TMP/migrate.log"
  ALERT_SENT="$TMP/migration-alert-sent"
  {
    if [ -f "$MIGRATE_BUNDLE" ]; then
      node "$MIGRATE_BUNDLE"
    else
      npm run db:migrate
    fi
    echo $? > "$MIGRATE_LOG.exit"
  } 2>&1 | tee "$MIGRATE_LOG"
  MIGRATION_EXIT_CODE=$(cat "$MIGRATE_LOG.exit" 2>/dev/null || echo 1)
  rm -f "$MIGRATE_LOG.exit"

  if [ "$MIGRATION_EXIT_CODE" = 0 ]; then
    echo "✅ Database migrations completed successfully"
    rm -f "$ALERT_SENT"
  else
    echo "🚨 Migration exited with code: $MIGRATION_EXIT_CODE"
    # One alert per container: with a restart policy it fails again and again.
    if [ ! -e "$ALERT_SENT" ]; then
      node scripts/notify-migration-failure.mjs "$MIGRATION_EXIT_CODE" "$MIGRATE_LOG" || true
      touch "$ALERT_SENT" || true
    fi
    # REPAIRS_INTERRUPTED_EXIT_CODE in scripts/lib/migration-lock.ts: a table was
    # in use, for example by a backup, but no migration is missing.
    if [ "$MIGRATION_EXIT_CODE" = 75 ]; then
      echo "   No migration is missing, so the app starts."
    elif [ "$MIGRATION_FAILURE" = "stop" ]; then
      echo "   The app does not start, because MIGRATION_FAILURE=stop. The error is above."
      echo "   - Fix the cause and start again: the migration is retried on every start."
      echo "   - Or go back: set TIMEWREN_VERSION to the version you ran before. The failed"
      echo "     migration was rolled back, so no restore is needed."
      echo "   - Or start anyway on the old schema: MIGRATION_FAILURE=continue and"
      echo "     HEALTH_SCHEMA_CHECK=off. Pages can fail."
      exit 1
    else
      echo "   /api/health answers 503 while a migration is missing, so a health-checked"
      echo "   rollout keeps the previous version (HEALTH_SCHEMA_CHECK=off turns it off)."
      echo "   App will start anyway (incident 2026-08-14: a silent migration failure"
      echo "   hid the menu for every customer for a week)"
    fi
  fi
else
  echo "⏭️  Skipping migrations (set MIGRATE_ON_START=1 to enable)"
fi

# Start the Next.js application
echo ""
echo "🌟 Starting Next.js server..."
exec node server.js
