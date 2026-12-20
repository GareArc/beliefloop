#!/usr/bin/env bash
# Builds and starts the real stack in its own Compose project, checks readiness, then checks a clean shutdown.
set -euo pipefail
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME=beliefloop-smoke PORT="${SMOKE_PORT:-3999}" DB_PORT="${SMOKE_DB_PORT:-54329}"
trap 'docker compose down --volumes --timeout 5 >/dev/null 2>&1' EXIT

docker compose up --build --detach --wait
curl --fail --silent --show-error "http://127.0.0.1:${PORT}/readyz"
echo

docker compose stop db
status=$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${PORT}/readyz")
echo "readiness without database: ${status}"
[ "$status" = 503 ]

docker compose stop app
exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$(docker compose ps --all --quiet app)")
echo "app exit code after SIGTERM: ${exit_code}"
[ "$exit_code" = 0 ]
