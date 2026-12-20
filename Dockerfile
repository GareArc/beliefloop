FROM oven/bun:1.3.11-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY contracts ./contracts
COPY src ./src
COPY drizzle ./drizzle
RUN bun run build
USER bun
CMD ["bun", "dist/main.js"]
