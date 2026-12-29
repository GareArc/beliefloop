// The development demo. Read evals/demo/README.md first: it says what is real and what is simulated.
//
//   bun run demo:start      Serves the workspace on the demo's own databases, with real models. Starts again where it was.
//   bun run demo:reset      Drops the databases of the demo and nothing else.
//   bun run demo:capture    Writes the run that demo:walk finished to evals/demo, without what models were sent or answered.
//   bun run demo:replay     Serves that file from a throwaway copy, without a model.
//
// PORT is 3100 unless it is set, and the GitHub double of `start` listens on the next one.
import { fileURLToPath } from "node:url"
import { gunzipSync, gzipSync } from "node:zlib"
import { SQL } from "bun"
import { ExecutionMode } from "@beliefloop/contracts/http"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { PULL_REQUESTS } from "../evals/development/scenario"
import { presentTables } from "../evals/recordings"
import { runCli } from "../src/cli"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { createGitHubReader } from "../src/infrastructure/github/reader"
import { createHttpApp } from "../src/infrastructure/http/app"
import { logToConsole } from "../src/shared/log"
import { checkSnapshot, readTables, restoreTables, type Snapshot } from "./demo-snapshot"
import { type DemoPullRequest, serveGitHubDouble } from "./github-double"
import { configOf, createOwn, dropOwn, existsOwn, urlOf } from "./own-database"
import { createModels, DEFAULT_MODELS } from "../src/infrastructure/models"

const PENDING = 2
const DEMO = "beliefloop_demo"
const REPLAY = "beliefloop_demo_replay"
const PORT = Number(process.env.PORT ?? 3100)
const REPLAY_FILE = fileURLToPath(new URL("../evals/demo/replay.json.gz", import.meta.url))
// The record of the walk, from where demo:walk writes it to where demo:capture keeps it with its run.
const WALK_FILE = fileURLToPath(new URL("../dist/demo-walk.json", import.meta.url))
const CAPTURED_WALK_FILE = fileURLToPath(new URL("../evals/demo/walk.json", import.meta.url))
const WEB_DIR = fileURLToPath(new URL("../dist/web", import.meta.url))

// Short enough to watch. Everything else is what a normal start uses.
const QUIET_SECONDS = 45
const settings = {
  ...DEFAULT_SETTINGS,
  batch: { ...DEFAULT_SETTINGS.batch, maxAgeMs: 3_000 },
  candidates: { ...DEFAULT_SETTINGS.candidates, quietMs: QUIET_SECONDS * 1_000 },
}

async function start() {
  const isNew = !(await existsOwn(DEMO))
  // A demo that ran before can have its key in the settings.
  const { missingSecrets } = createModels(DEFAULT_MODELS, process.env)
  if (missingSecrets.length > 0 && (isNew || !process.env.SETTINGS_ENCRYPTION_KEY)) {
    console.log(`PENDING: the demo needs ${missingSecrets.join(", ")}. \`bun run demo:replay\` works without one.`)
    process.exit(PENDING)
  }
  if (isNew) await createOwn(DEMO)
  const { databaseUrl, memoryDatabaseUrl } = configOf(DEMO)
  Object.assign(process.env, { DATABASE_URL: databaseUrl, MEMORY_DATABASE_URL: memoryDatabaseUrl, HOST: "127.0.0.1", PORT: String(PORT) })
  const double = serveGitHubDouble(PORT + 1, isNew ? ["webLimit"] : ["webLimit", ...(await collected())])
  console.log(`The demo opens at http://127.0.0.1:${PORT}. Its GitHub is simulated at ${double.url}`)
  await runCli(["serve"], {
    identity: { kind: "simulated" },
    settings,
    github: createGitHubReader({ apiUrl: double.url.origin }),
    session: { mode: ExecutionMode.Live, note: `Development demo with real models. The documents, the people and GitHub are invented. A question waits ${QUIET_SECONDS} seconds for its review instead of 10 minutes.` },
  })
}

// The double forgets its state when it stops, so what was collected before counts as merged.
async function collected(): Promise<DemoPullRequest[]> {
  const sql = new SQL(urlOf(DEMO), { max: 1 })
  try {
    const rows: { number: number }[] = await sql`select number from intake_pull_requests`
    return (Object.keys(PULL_REQUESTS) as DemoPullRequest[]).filter(name => rows.some(({ number }) => number === PULL_REQUESTS[name].number))
  } catch {
    // The start before this one ended before it had migrated.
    return []
  } finally {
    await sql.close()
  }
}

async function capture() {
  if (!(await existsOwn(DEMO))) throw new Error("There is no demo to capture. Run demo:start and demo:walk first.")
  const walk = (await Bun.file(WALK_FILE).json()) as { revision: string; startedAt: string; failed: number; ids: { ticketId?: string } }
  if (walk.failed > 0) throw new Error("The walk had failed checks. Capture a run whose walk passed.")
  // The build and the date are those of the run, which may be older than this checkout.
  const snapshot: Snapshot = { recordedAt: walk.startedAt, revision: walk.revision, tables: await readTables(urlOf(DEMO)) }
  checkSnapshot(snapshot)
  if (!snapshot.tables.tickets?.some(({ id }) => id === walk.ids.ticketId)) throw new Error("The record of the walk belongs to another run")
  // One row per line, so that a person can read it with zcat.
  const lines = Object.entries(snapshot.tables).map(([name, rows]) => ` ${JSON.stringify(name)}: [${rows.map(row => `\n  ${JSON.stringify(row)}`).join(",")}\n ]`)
  const text = `{"recordedAt": ${JSON.stringify(snapshot.recordedAt)}, "revision": ${JSON.stringify(snapshot.revision)}, "tables": {\n${lines.join(",\n")}\n}}\n`
  await Bun.write(REPLAY_FILE, gzipSync(text, { level: 9 }))
  await Bun.write(CAPTURED_WALK_FILE, Bun.file(WALK_FILE))
  logToConsole("demo_captured", { file: REPLAY_FILE, rows: Object.fromEntries(Object.entries(snapshot.tables).map(([name, rows]) => [name, rows.length])) })
}

async function replay() {
  const file = Bun.file(REPLAY_FILE)
  if (!(await file.exists())) throw new Error("There is no captured run. Run demo:capture first.")
  const snapshot = JSON.parse(gunzipSync(await file.bytes()).toString()) as Snapshot
  // No key, so that a call would fail even if something asked for one.
  for (const { keyEnv } of Object.values(DEFAULT_MODELS.profiles)) if (keyEnv) delete process.env[keyEnv]
  await dropOwn(REPLAY)
  await createOwn(REPLAY)
  await restoreTables(urlOf(REPLAY), presentTables(snapshot.tables))
  const refuse = async () => {
    throw new OperationError(OperationErrorCode.Unavailable, "A replay asks no GitHub")
  }
  const app = await compose(configOf(REPLAY, PORT), {
    log: logToConsole,
    identity: { kind: "simulated" },
    settings,
    github: { checkAccess: refuse, listPullRequests: refuse, describePullRequest: refuse, readPullRequest: refuse, checkToken: refuse, readAccount: refuse, listRepositories: refuse, readRepository: refuse },
    session: {
      mode: ExecutionMode.Replay,
      note: `Recorded on ${snapshot.recordedAt.slice(0, 10)} from build ${snapshot.revision.slice(0, 12)} with real models and invented inputs. No model runs now. What you write goes to a throwaway copy: a new conclusion or document stays pending.`,
    },
  })
  // Unlike `serve`, this starts neither dispatch, collection, resolutions nor the projection, so nothing is computed.
  const http = createHttpApp(() => app.readiness(), { webDir: WEB_DIR, api: app.api })
  const server = Bun.serve({ hostname: "127.0.0.1", port: PORT, fetch: http.fetch })
  logToConsole("replaying", { url: server.url.href, recordedAt: snapshot.recordedAt, revision: snapshot.revision })
  const stop = async () => {
    server.stop(true).catch(() => {})
    await app.close()
    await dropOwn(REPLAY)
    process.exit()
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
}

async function reset() {
  for (const name of [DEMO, REPLAY]) await dropOwn(name)
  logToConsole("demo_reset", { dropped: [DEMO, REPLAY].flatMap(name => [name, `${name}_memory`]) })
}

const COMMANDS: Record<string, () => Promise<void>> = { start, reset, capture, replay }
const [name = ""] = process.argv.slice(2)
if (!Object.hasOwn(COMMANDS, name)) throw new Error(`Commands: ${Object.keys(COMMANDS).join(", ")}`)
await COMMANDS[name]!()
if (name !== "replay") process.exit()
