# The frontend: Node and pnpm. Nothing here knows the backend.
FROM node:24-slim AS web
WORKDIR /build/web
ENV CI=true
COPY web/package.json web/pnpm-lock.yaml ./
# The pnpm that package.json names.
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
RUN pnpm install --frozen-lockfile
COPY contracts ../contracts
COPY openapi ../openapi
COPY web ./
RUN pnpm build

# The backend: Bun. Its install reads the manifests of the two shared packages and no file of the frontend.
FROM oven/bun:1.4.5-slim AS manifests
WORKDIR /build/backend
COPY contracts/package.json ../contracts/
COPY openapi/package.json ../openapi/
COPY backend/package.json backend/bun.lock backend/bunfig.toml ./

FROM manifests AS server
RUN bun install --frozen-lockfile
COPY contracts ../contracts
COPY openapi ../openapi
COPY backend/tsconfig.json ./
COPY backend/scripts/build.ts ./scripts/
COPY backend/db ./db
COPY backend/src ./src
RUN bun run build

FROM manifests AS dependencies
RUN bun install --frozen-lockfile --production
# Transformers.js stores downloaded weights beside its own code, so the runtime user must own that directory.
RUN install --directory --owner=bun node_modules/@huggingface/transformers/.cache

# The whole product: /app is the folder backend/ without its sources, and the built frontend is in dist/web.
FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY --from=dependencies /build/backend/node_modules ./node_modules
COPY backend/package.json backend/workspace.yaml ./
COPY backend/db/core/migrations ./db/core/migrations
COPY backend/db/memory/migrations ./db/memory/migrations
COPY --from=server /build/backend/dist ./dist
COPY --from=web /build/web/dist ./dist/web
# So that an operator types `docker compose exec app beliefloop setup`, whatever the folder and the entry point are called.
RUN printf '#!/bin/sh\nexec bun /app/dist/main.js "$@"\n' > /usr/local/bin/beliefloop && chmod +x /usr/local/bin/beliefloop
USER bun
CMD ["bun", "dist/main.js"]
