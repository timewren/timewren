#!/usr/bin/env bash
# End-to-end smoke test of a built image, run by ci.yml before a release is
# deployed (docs/RELEASING.md).
#
#   scripts/e2e/release-smoke.sh <image> [expected version] [playwright args]
#
# Starts PostgreSQL 18 and the image with MIGRATE_ON_START=1 on an empty
# database, checks that /api/health is healthy (and reports the expected
# version and an up-to-date schema), then runs tests/e2e/core-flow.spec.ts in a
# browser: sign-up, sign-in, client, project and time entry, and
# check-in.spec.ts: attendance in two tabs. Needs Docker, npm ci and a Chromium
# for Playwright. Uses free ports, no secrets and no external services, and
# removes its containers on exit.
set -euo pipefail

cd "$(dirname "$0")/../.."
IMAGE=${1:?usage: release-smoke.sh <image> [expected version] [playwright args]}
EXPECTED=${2:-}
shift $(($# < 2 ? $# : 2))

RUN_ID=release-smoke-$$
cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- app log" >&2
    docker logs --tail 60 "$RUN_ID-app" >&2 2>&1 || true
  fi
  docker rm -f -v "$RUN_ID-app" "$RUN_ID-db" >/dev/null 2>&1 || true
  docker network rm "$RUN_ID" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap "exit 143" TERM INT

free_port() {
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}
random_hex() { node -p 'require("crypto").randomBytes(32).toString("hex")'; }

docker network create "$RUN_ID" >/dev/null
docker run -d --name "$RUN_ID-db" --network "$RUN_ID" --network-alias db \
  -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql:rw,size=1g \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=timetrack_e2e \
  postgres:18-alpine >/dev/null
for i in $(seq 120); do
  # Over TCP: the init phase runs a temporary server on the unix socket only.
  docker exec "$RUN_ID-db" pg_isready -h 127.0.0.1 -U postgres -q && break
  [ "$i" -lt 120 ] || { echo "PostgreSQL did not start" >&2; exit 1; }
  sleep 0.5
done
DB_PORT=$(docker port "$RUN_ID-db" 5432/tcp | sed 's/.*://')

# The app must know its own public URL, so the port is chosen beforehand.
# Same settings as the webServer in playwright.config.ts.
APP_PORT=$(free_port)
export E2E_BASE_URL="http://localhost:$APP_PORT"
docker run -d --name "$RUN_ID-app" --network "$RUN_ID" \
  -p "127.0.0.1:$APP_PORT:3000" \
  -e DATABASE_URL=postgresql://postgres@db:5432/timetrack_e2e \
  -e MIGRATE_ON_START=1 \
  -e BETTER_AUTH_SECRET="$(random_hex)" -e ENCRYPTION_KEY="$(random_hex)" \
  -e CRON_SECRET="$(random_hex)" \
  -e NEXT_PUBLIC_APP_URL="$E2E_BASE_URL" \
  -e NEXT_PUBLIC_MARKETING_URL="$E2E_BASE_URL" \
  -e NEXT_PUBLIC_BRAND=timetrack \
  -e NEXT_PUBLIC_REGISTRATION_ENABLED=true \
  -e REQUIRE_EMAIL_VERIFICATION=true \
  -e STORE_BILLING_ENABLED=1 \
  -e ADMIN_EMAIL=instance-admin@example.invalid \
  "$IMAGE" >/dev/null

# Exit code 0 only for 200 and the expected version; prints the last answer.
node scripts/release/verify.mjs --url "$E2E_BASE_URL/api/health" \
  --expect "${EXPECTED:-$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$IMAGE" | sed -n 's/^APP_VERSION=//p')}" \
  --timeout 120 --stable 1 --interval 1

# "unknown" also answers 200, for example when the image lacks the migration
# journal, and would leave the schema part of the health check without effect.
SCHEMA=$(node -e 'fetch(process.argv[1]).then((r)=>r.json()).then((b)=>console.log(b.checks?.schema?.status))' \
  "$E2E_BASE_URL/api/health")
[ "$SCHEMA" = ok ] || { echo "checks.schema is \"$SCHEMA\", expected \"ok\"" >&2; exit 1; }

export DATABASE_URL="postgresql://postgres@127.0.0.1:$DB_PORT/timetrack_e2e"
npx playwright test core-flow.spec.ts check-in.spec.ts "$@"
