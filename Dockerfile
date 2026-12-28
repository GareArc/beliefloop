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

# Claude Code, unmodified, as its vendor publishes it for each architecture. The digest is of that file, so that another one
# ends the build. A build for any other architecture ends at the stage that does not exist. Only the target `bundled`
# downloads them. How to go to another version: docs/cli-models.md
FROM scratch AS claude-code-amd64
ADD --checksum=sha256:2da49c7c61ec87f27789f9f2e0cbd40b39a1dffa156f10df74c3e674cd83368a \
  https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.358.tgz /claude-code.tgz

FROM scratch AS claude-code-arm64
ADD --checksum=sha256:481284aeba50821b2ba3dbd10a9e94e348f85ccc3133b9b8b50ac80123693844 \
  https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.358.tgz /claude-code.tgz

FROM claude-code-${TARGETARCH} AS claude-code-download

FROM oven/bun:1.3.11-slim AS claude-code
COPY --from=claude-code-download /claude-code.tgz /tmp/
RUN install --directory /opt/beliefloop/claude-code \
  && tar --extract --gzip --no-same-owner --strip-components=1 --directory /opt/beliefloop/claude-code --file /tmp/claude-code.tgz \
  && chmod -R u=rwX,go=rX /opt/beliefloop

# The server without any command-line tool.
FROM oven/bun:1.3.11-slim AS api
WORKDIR /app
COPY package.json bun.lock ./
COPY openapi/package.json ./openapi/
RUN bun install --frozen-lockfile --production
# Transformers.js stores downloaded weights beside its own code, so the runtime user must own that directory.
RUN install --directory --owner=bun node_modules/@huggingface/transformers/.cache
# The logins of the command-line tools, which nobody but the runtime user may open. Compose puts a volume here.
RUN install --directory --owner=bun --group=bun --mode=0700 /var/lib/beliefloop /var/lib/beliefloop/claude-code
COPY --from=builder /app/dist ./dist
COPY drizzle ./drizzle
COPY drizzle-memory ./drizzle-memory
COPY models.yaml workspace.yaml ./
USER bun
CMD ["bun", "dist/main.js"]

# The same with the supported command-line tools, which root owns and the server can only run.
FROM api AS bundled
COPY --from=claude-code /opt/beliefloop /opt/beliefloop
