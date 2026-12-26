FROM oven/bun:1.3.11-slim AS builder
WORKDIR /app
COPY package.json bun.lock ./
COPY openapi/package.json ./openapi/
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY contracts ./contracts
COPY openapi ./openapi
COPY src ./src
COPY web ./web
RUN bun run build

FROM oven/bun:1.3.11-slim
WORKDIR /app
COPY package.json bun.lock ./
COPY openapi/package.json ./openapi/
RUN bun install --frozen-lockfile --production
# Transformers.js stores downloaded weights beside its own code, so the runtime user must own that directory.
RUN install --directory --owner=bun node_modules/@huggingface/transformers/.cache
COPY --from=builder /app/dist ./dist
COPY drizzle ./drizzle
COPY drizzle-memory ./drizzle-memory
COPY models.yaml workspace.yaml ./
USER bun
CMD ["bun", "dist/main.js"]
