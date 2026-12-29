#!/usr/bin/env bash
# Builds and starts the real stack in its own Compose project, checks readiness, then checks a clean shutdown.
set -euo pipefail
cd "$(dirname "$0")/.."

# With compose.test.yaml, so that it never touches the data of a deployment.
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}:compose.test.yaml"
export COMPOSE_PROJECT_NAME=beliefloop-smoke PORT="${SMOKE_PORT:-3999}" BIND_ADDRESS=127.0.0.1 TEST_DB_PORT="${SMOKE_DB_PORT:-54329}"
# All that a new installation needs, with invented values. Nobody signs in here.
export PUBLIC_BASE_URL="http://localhost:${PORT}" SESSION_SECRET=smoke-session-secret-of-32-characters SETTINGS_ENCRYPTION_KEY=smoke-settings-key-of-32-characters
export GOOGLE_CLIENT_ID='' GOOGLE_CLIENT_SECRET='' GOOGLE_ALLOWED_DOMAIN='' BOOTSTRAP_ADMIN_EMAIL=''
trap 'docker compose down --volumes --timeout 5 >/dev/null 2>&1' EXIT

docker compose up --build --detach --wait
# Ready means both databases: Core, and the Memory database that the app created on the same server.
readiness=$(curl --fail --silent --show-error "http://127.0.0.1:${PORT}/readyz")
echo "${readiness}"
grep --quiet '"core":{"ready":true' <<<"${readiness}"
grep --quiet '"memory":{"ready":true' <<<"${readiness}"
grep --quiet '"auth":{"ready":true,"problems":\[\],"state":"setup_required"' <<<"${readiness}"

for path in api/session api/findings api/documents; do
  status=$(curl --silent --output /dev/null --write-out '%{http_code}' --header 'X-Member-Id: alex' "http://127.0.0.1:${PORT}/${path}")
  echo "${path} without a session: ${status}"
  [ "$status" = 401 ]
done
[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${PORT}/api/openapi.json")" = 200 ]

# The code for the first setup comes from the command line while the server runs, works once and stands in no log.
code=$(docker compose exec -T app beliefloop setup | sed -n 's/^Setup code: //p')
[ -n "$code" ]
redeem() {
  curl --silent --output /dev/null --write-out '%{http_code}' --header 'Content-Type: application/json' --data "{\"code\":\"${code}\"}" "http://127.0.0.1:${PORT}/api/auth/setup/code"
}
[ "$(redeem)" = 200 ]
[ "$(redeem)" = 403 ]
if docker compose logs app | grep --quiet --fixed-strings -- "$code"; then exit 1; fi
echo "setup code: redeemed once"

memory_tables=$(docker compose exec -T db psql --username beliefloop --dbname beliefloop_memory --tuples-only --no-align \
  --command "select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public'")
echo "memory database tables: ${memory_tables}"
[ "$memory_tables" = "projection_documents,projection_indexes" ]
core_projection_tables=$(docker compose exec -T db psql --username beliefloop --dbname beliefloop --tuples-only --no-align \
  --command "select count(*) from information_schema.tables where table_name like 'projection%'")
echo "projection tables in the core database: ${core_projection_tables}"
[ "$core_projection_tables" = 0 ]

# An installation of an earlier version keeps its sign-in in the environment while it has no key to store it with. Without
# the domain nobody gets in, and the probe names the setting.
export SETTINGS_ENCRYPTION_KEY='' GOOGLE_CLIENT_ID=smoke-client GOOGLE_CLIENT_SECRET=smoke-client-secret GOOGLE_ALLOWED_DOMAIN=example.com BOOTSTRAP_ADMIN_EMAIL=admin@example.com
GOOGLE_ALLOWED_DOMAIN='' docker compose up --detach --no-build app
unconfigured=""
for _ in $(seq 30); do
  unconfigured=$(curl --silent "http://127.0.0.1:${PORT}/readyz" || true)
  grep --quiet '"auth":{"ready":false' <<<"${unconfigured}" && break
  sleep 1
done
echo "readiness without a domain: ${unconfigured}"
grep --quiet 'GOOGLE_ALLOWED_DOMAIN is required' <<<"${unconfigured}"
[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${PORT}/api/session")" = 503 ]
# On an installation without an Admin, the address of the first one is as necessary.
BOOTSTRAP_ADMIN_EMAIL='' docker compose up --detach --no-build app
for _ in $(seq 30); do
  unconfigured=$(curl --silent "http://127.0.0.1:${PORT}/readyz" || true)
  grep --quiet 'BOOTSTRAP_ADMIN_EMAIL is required' <<<"${unconfigured}" && break
  sleep 1
done
echo "readiness without a first Admin: ${unconfigured}"
grep --quiet 'BOOTSTRAP_ADMIN_EMAIL is required' <<<"${unconfigured}"
docker compose up --detach --no-build --wait app

docker compose stop db
status=$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${PORT}/readyz")
echo "readiness without database: ${status}"
[ "$status" = 503 ]

docker compose stop app
exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$(docker compose ps --all --quiet app)")
echo "app exit code after SIGTERM: ${exit_code}"
[ "$exit_code" = 0 ]
