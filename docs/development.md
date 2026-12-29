# Developing BeliefLoop

The repository holds two projects that install, build and test on their own. They meet only in two packages that both link and neither owns.

| Folder | What it is | Tools |
|---|---|---|
| `web/` | The frontend | Node (see `engines`) and the pnpm of `packageManager` in [its package.json](../web/package.json) |
| `backend/` | Server, jobs, evaluations and [database](#database) | The Bun of `packageManager` in [its package.json](../backend/package.json), Docker for PostgreSQL |
| `contracts/` | `@beliefloop/contracts`: the Zod schemas and types that both share | None. It has no install and no build |
| `openapi/` | `@beliefloop/api`: the [generated document and SDK](../openapi/README.md) | None to use it. The backend generates it |
| `tests/`, `scripts/` | What needs both projects, or neither | See [the whole product](#the-whole-product) |

The root has no `package.json` and no lockfile. Run each command in the folder of its project.

## Frontend

Node and pnpm are enough. `npm install --global pnpm` gives you any pnpm, and that one fetches the pinned version.

```sh
cd web
pnpm install
VITE_API_TARGET=https://beliefloop.example.com pnpm dev   # http://localhost:5173
```

`VITE_API_TARGET` names the server that answers `/api`, by default `http://127.0.0.1:3000`. A server with a real sign-in accepts the page only if its `PUBLIC_BASE_URL` is the address of the page, see [for the frontend](deployment.md#10-for-the-frontend). [Binding the screens](frontend-handoff.md) describes the client and the modes.

| Command | |
|---|---|
| `pnpm dev`, `pnpm build` | Development server, production build in `web/dist` |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` | One check each |
| `pnpm test:changed` | Only the tests that your uncommitted changes can break |
| `pnpm format` | Writes the format |
| `pnpm check` | All of them and the build, as in CI |

## Backend

**Use the pinned Bun**, 1.4.5. `packageManager` decides, and a test fails on any other version. With [mise](https://mise.jdx.dev), `mise trust && mise install` in `backend/` installs it and switches to it in this folder. Without it: `curl -fsSL https://bun.com/install | bash -s "bun-v1.4.5"`. Homebrew installs the newest version, which can be another one. A new version is one pull request that changes every place that [check_boundaries.py](../scripts/check_boundaries.py) names.

```sh
cd backend
bun install
bun run dev:fixtures                                      # every operation with invented data: no database, no key
bun run db:start && bun run dev                           # the real server. It restarts on a change
```

| Command | |
|---|---|
| `bun run dev`, `bun run start`, `bun run build` | Server with and without a restart on changes, production build in `backend/dist` |
| `bun run db:start` | The database for tests and development, in Docker |
| `bun setup` | Code for the first setup of a server that runs from source. In Docker: `docker compose exec app beliefloop setup` |
| `bun run typecheck`, `bun run test` | Types, unit, contract and SDK tests. `bun run test --changed` runs those that your uncommitted changes can break, `--changed=main` those of your branch |
| `bun run test:integration` | On a database of its own, never on the data of a deployment. Takes `--changed` too |
| `bun run check` | Everything that needs no database, as in CI |
| `bun run docs:api` | Regenerates the [API documents and the SDK](../openapi/README.md#how-it-stays-up-to-date) |

Evaluations, demos and diagnostics are further scripts of [package.json](../backend/package.json), and [some cost money](paid-work.md). The server and these scripts read the settings from the `.env` at the root, the same file that Compose reads. The database is another one than that of a deployment, which has no port on the machine: `bun run db:start` starts it on `127.0.0.1:54321`, and [dev.env](../backend/dev.env) names it. A variable of the shell wins over both files. To start empty: `docker compose --project-name beliefloop-test down --volumes`.

A server from source has no frontend: use `pnpm dev` beside it. To let it serve the built one, run `pnpm build --outDir ../backend/dist/web --emptyOutDir` in `web/`.

## The whole product

Docker is enough: `docker compose up --build --wait`, see [deployment](deployment.md). The image builds both projects in stages of their own.

These checks cross the projects. Run them at the root, with both installed:

| Command | |
|---|---|
| `python3 scripts/check_docs.py`, `python3 scripts/check_boundaries.py` | Links, agent guidance and that `.env.example` names what Compose reads, and that the projects stay apart. They need Python alone |
| `bun test tests/web-client` | The typed client of the frontend against the real HTTP layer |
| `bun tests/browser/run.ts` | The harness in Chromium, on fixtures or with `--url` on a running server |
| `scripts/smoke-compose.sh` | The image: start, readiness, first setup, loss of the database, clean stop |
| `bun tests/acceptance/run.ts` | The image through the whole product, with simulated Google, GitHub and model |

## What runs on a pull request

[checks.yml](../.github/workflows/checks.yml) runs what a change can break:

| Change | Jobs |
|---|---|
| Documents | `repository` |
| `web/` | `web` |
| `backend/` | `backend`, `integration` |
| `contracts/`, `openapi/` | `web`, `backend`, `integration`, `product` |
| The image, dependencies, the schema, the start of the server, HTTP, the client in `web/src/api` | `product` as well |
| Compose, a workflow, any file that no filter knows | Everything |

Inside a job, Vitest and Bun follow the imports and run the tests that reach a changed file. Types, lint and builds always look at the whole project. Everything runs after a merge to `main`, and when you start the workflow by hand.

Imports do not show everything, so:

- **A changed file of the backend that is no TypeScript**, such as a migration, a fixture, `workspace.yaml` or the lockfile, runs all its tests.
- **A test that starts a program** as a process of its own names it in an `import()` that nobody calls. An `import type` does not count. See [spawn-app.ts](../backend/tests/integration/spawn-app.ts).
- **A test that reads source code as text** belongs into `test:sources` in [package.json](../backend/package.json). These always run.

The files `reliability-*.test.ts` kill real processes and cut connections; the [reliability audit](reliability-audit.md#9-regression-tests) says what each covers. Most integration tests start the whole app, so a change in `backend/src` runs most of them. `checks` is the one result to look at: it fails if any job that ran failed.

## Contracts

Import `@beliefloop/contracts`, `@beliefloop/contracts/http` or, for tests and fixtures, `@beliefloop/contracts/http/examples`. Nothing else is exported.

Both projects **link** the folder, pnpm with `link:` and Bun with a `workspaces` entry of the backend. So a change is there at once in both, also in a running dev server, and nothing has to be installed or published again. The contracts name `zod` as a peer, and each project brings its own copy of the same version: Bun puts a link into `contracts/node_modules`, and `web/` resolves it itself, by `dedupe` in `vite.config.ts` and `paths` in `tsconfig.json`. Change the version in all three manifests together. [check_boundaries.py](../scripts/check_boundaries.py) compares them.

A changed contract needs `bun run docs:api` in `backend/`. A commit hook does it if the backend is installed, and CI does it on the pull request otherwise.

## Database

Core and Memory are two databases with their own schema and history. The TypeScript schema is the source, Drizzle Kit writes the migrations, and every start of the server applies them.

| Folder of `backend/db/` | |
|---|---|
| `core/schema/`, `memory/schema/` | The tables, one file per owner |
| `core/migrations/`, `memory/migrations/` | Generated SQL with its snapshots. **Never edit, regenerate or remove a merged one** |
| `columns.ts` | Column types that both use |

Connections, transactions and stores are in `backend/src/infrastructure/postgres/`.

**Add a table or change a column**

1. Edit or add the file in `core/schema/` or `memory/schema/`. A new Core file has to be named in [boundaries.test.ts](../backend/tests/contract/boundaries.test.ts), as part of the cognitive loops or of the product.
2. `bun run db:generate --name add_example`, or `bun run db:generate:memory --name add_example`.
3. Read the SQL. Drizzle Kit asks whether a column is new or renamed. What it cannot express, such as an extension, a trigger or first rows, is added to the new file by hand and listed in [migrations.test.ts](../backend/tests/contract/migrations.test.ts).
4. `bun run db:check` compares schema, snapshots and SQL of both histories. Then run `bun run test:integration`.
5. Commit the schema and the migration together. After a rebase onto somebody else's migration, remove your own and generate it again.

`bun run db:migrate` applies both histories without starting the server. Never use `drizzle-kit push`.

## If you have an older checkout

1. Remove what the root had installed and built: `rm -rf node_modules dist openapi/node_modules`. Keep `.env` and `volumes/`: both stay where they are, and the data goes on.
2. Install the project that you work on, as above. Backend work also sets the commit hook as before.
3. Rebase an open branch with `git rebase origin/main`. Git follows the moved files. A new file may land in an old folder: move it to `backend/`, or its test to `web/tests/`. Then replace relative imports of `contracts` by `@beliefloop/contracts`.

| Before, at the root | Now |
|---|---|
| `bun install` | `bun install` in `backend/`, `pnpm install` in `web/` |
| `bun run dev:web`, `build:web`, `lint:web`, `format:web`, `format:web:check` | `pnpm dev`, `build`, `lint`, `format`, `format:check` in `web/` |
| `bun run build:server` | `bun run build` in `backend/` |
| `bun run check` | `bun run check` in `backend/`, `pnpm check` in `web/`, and the two Python checks |
| `bun run test:web` | `bun tests/browser/run.ts` |
| `bun run accept:foundation`, `smoke:compose`, `docs:check` | `bun tests/acceptance/run.ts`, `scripts/smoke-compose.sh`, `python3 scripts/check_docs.py` |
| Every other `bun run …` | The same name in `backend/` |
| `drizzle/`, `drizzle-memory/`, `src/infrastructure/postgres/schema/`, `…/memory-schema/` | `backend/db/core/migrations/`, `backend/db/memory/migrations/`, `backend/db/core/schema/`, `backend/db/memory/schema/` |
