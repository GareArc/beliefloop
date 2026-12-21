#!/usr/bin/env bash
# Builds and starts the real stack in its own Compose project, checks readiness, then checks a clean shutdown.
set -euo pipefail
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME=beliefloop-smoke PORT="${SMOKE_PORT:-3999}" DB_PORT="${SMOKE_DB_PORT:-54329}"
trap 'docker compose down --volumes --timeout 5 >/dev/null 2>&1' EXIT

docker compose up --build --detach --wait
# Ready means both databases: Core, and the Memory database that the app created on the same server.
readiness=$(curl --fail --silent --show-error "http://127.0.0.1:${PORT}/readyz")
echo "${readiness}"
grep --quiet '"core":{"ready":true' <<<"${readiness}"
grep --quiet '"memory":{"ready":true' <<<"${readiness}"
memory_tables=$(docker compose exec -T db psql --username beliefloop --dbname beliefloop_memory --tuples-only --no-align \
  --command "select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public'")
echo "memory database tables: ${memory_tables}"
[ "$memory_tables" = "projection_documents,projection_indexes" ]
core_projection_tables=$(docker compose exec -T db psql --username beliefloop --dbname beliefloop --tuples-only --no-align \
  --command "select count(*) from information_schema.tables where table_name like 'projection%'")
echo "projection tables in the core database: ${core_projection_tables}"
[ "$core_projection_tables" = 0 ]

docker compose stop db
status=$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${PORT}/readyz")
echo "readiness without database: ${status}"
[ "$status" = 503 ]

docker compose stop app
exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$(docker compose ps --all --quiet app)")
echo "app exit code after SIGTERM: ${exit_code}"
[ "$exit_code" = 0 ]
