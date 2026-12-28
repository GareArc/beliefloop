#!/usr/bin/env bash
# Builds the image with the command-line tools and checks them in it, then in the whole stack, without an account and without
# a call that costs anything. Every login is INVENTED and every vendor SIMULATED, so it proves nothing about a real account.
# Run it by hand for another version of a tool or another architecture. CI downloads no tool and does not run it.
#   scripts/smoke-cli-image.sh            builds both images
#   SKIP_BUILD=1 scripts/smoke-cli-image.sh   uses beliefloop-cli-smoke:bundled and :api as they are
set -euo pipefail
cd "$(dirname "$0")/.."

readonly IMAGE=beliefloop-cli-smoke TOOL=/opt/beliefloop/claude-code/claude HOME_OF_TOOL=/var/lib/beliefloop/claude-code
export COMPOSE_PROJECT_NAME=beliefloop-cli-smoke PORT="${SMOKE_PORT:-3998}" DB_PORT="${SMOKE_DB_PORT:-54328}"
export PUBLIC_BASE_URL="http://localhost:${PORT}" SESSION_SECRET=smoke-session-secret-of-32-characters SETTINGS_ENCRYPTION_KEY=smoke-settings-key-of-32-characters
export GOOGLE_CLIENT_ID='' GOOGLE_CLIENT_SECRET='' GOOGLE_ALLOWED_DOMAIN='' BOOTSTRAP_ADMIN_EMAIL='' DEEPSEEK_API_KEY=''
readonly work=$(mktemp --directory)
# The images as built above, and no way out of the network of the stack.
stack() { docker compose --file compose.yaml --file "${work}/${TARGET}.yaml" "$@"; }
for target in bundled api; do
  printf 'services:\n  app:\n    image: %s:%s\n    pull_policy: never\nnetworks:\n  default:\n    internal: true\n' "$IMAGE" "$target" >"${work}/${target}.yaml"
done
TARGET=bundled
trap 'stack down --volumes --timeout 5 >/dev/null 2>&1 || true; rm -r "$work"' EXIT

if [ -z "${SKIP_BUILD:-}" ]; then
  docker build --target bundled --tag "${IMAGE}:bundled" .
  docker build --target api --tag "${IMAGE}:api" .
fi

in_image() { docker run --rm --init --network none "$@"; }
echo "architecture: $(docker image inspect --format '{{.Architecture}}' "${IMAGE}:bundled")"

# 1. Unmodified, owned by root, and only to be run by the user of the server.
[ "$(in_image "${IMAGE}:bundled" id --user --name)" = bun ]
in_image "${IMAGE}:bundled" "$TOOL" --version
[ -z "$(in_image "${IMAGE}:bundled" find /opt/beliefloop -writable -not -type l)" ]
[ "$(in_image "${IMAGE}:bundled" stat --format '%U %a' "$TOOL")" = "root 755" ]
in_image "${IMAGE}:bundled" test -f /opt/beliefloop/claude-code/LICENSE.md
# No login in the image, and a directory for it that nobody else opens.
[ "$(in_image "${IMAGE}:bundled" stat --format '%U %a' "$HOME_OF_TOOL")" = "bun 700" ]
[ -z "$(in_image "${IMAGE}:bundled" ls --almost-all "$HOME_OF_TOOL")" ]
in_image "${IMAGE}:api" test ! -e /opt/beliefloop
echo "files: checked"

# 2. The real tool through its real driver, without a network.
sources=()
for path in src contracts scripts tests tsconfig.json; do sources+=(--volume "${PWD}/${path}:/app/${path}:ro"); done
in_image "${sources[@]}" "${IMAGE}:bundled" bun scripts/smoke-cli-offline.ts claude-code "$TOOL" | tee "${work}/offline.txt" | cut --characters 1-200
grep --quiet '"valid":true' "${work}/offline.txt"

# 3. The stack starts without a login and without the internet, so it downloads nothing.
account() { stack exec -T app bun dist/main.js model-account "$1" claude-code 2>&1; }
stack up --detach --no-build --wait
if account status; then exit 1; fi
echo "started without a login"

# 4. A login lasts when the container is made anew, stands in no log, and ends with the command.
readonly SECRET=synthetic-secret-9f3a
login="{\"claudeAiOauth\":{\"accessToken\":\"${SECRET}\",\"refreshToken\":\"${SECRET}\",\"expiresAt\":4102444800000,\"scopes\":[\"user:inference\",\"user:profile\"],\"subscriptionType\":\"pro\",\"rateLimitTier\":\"default\"}}"
stack exec -T app sh -c "umask 077; cat >${HOME_OF_TOOL}/.credentials.json" <<<"$login"
account status
first=$(stack ps --quiet app)
stack up --detach --no-build --force-recreate --wait app
[ "$(stack ps --quiet app)" != "$first" ]
account status
echo "the login outlasted the container"

# 5. Back to an image without the tool and forth again, on the same volumes.
TARGET=api
stack up --detach --no-build --wait app
stack exec -T app test ! -e /opt/beliefloop
TARGET=bundled
stack up --detach --no-build --wait app
account status
echo "changed the image and back"

account logout
if account status; then exit 1; fi
stack exec -T app test ! -e "${HOME_OF_TOOL}/.credentials.json"
if stack logs | grep --quiet --fixed-strings "$SECRET"; then exit 1; fi
if docker history --no-trunc "${IMAGE}:bundled" | grep --quiet --ignore-case 'credentials.json'; then exit 1; fi
echo "signed out"
echo "valid: files, driver, start, login, change of image. SIMULATED vendor and login"
