FROM oven/bun:1.3.11-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
# Transformers.js stores downloaded weights beside its own code, so the runtime user must own that directory.
RUN install --directory --owner=bun node_modules/@huggingface/transformers/.cache
COPY contracts ./contracts
COPY src ./src
COPY drizzle ./drizzle
COPY drizzle-memory ./drizzle-memory
COPY models.yaml ./
RUN bun run build
USER bun
CMD ["bun", "dist/main.js"]
