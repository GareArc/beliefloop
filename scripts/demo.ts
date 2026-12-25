// The development demo. Read evals/demo/README.md first: it says what is real and what is simulated.
//
//   bun run demo:start      Serves the workspace on the demo's own databases, with real models. Starts again where it was.
//   bun run demo:reset      Drops the databases of the demo and nothing else.
//   bun run demo:capture    Writes the finished run to evals/demo/replay.json, without what models were sent or answered.
//   bun run demo:replay     Serves that file from a throwaway copy, without a model.
//
// PORT is 3100 unless it is set, and the GitHub double of `start` listens on the next one.
import { fileURLToPath } from "node:url"
import { SQL } from "bun"
import { ExecutionMode } from "../contracts/http"
import { OperationError, OperationErrorCode, TraceEventName } from "../contracts"
import { DOCUMENTS, PULL_REQUESTS } from "../evals/development/scenario"
import { runCli } from "../src/cli"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { createGitHubReader } from "../src/infrastructure/github/reader"
import { createHttpApp } from "../src/infrastructure/http/app"
import { migrateDatabase } from "../src/infrastructure/postgres/database"
import { logToConsole } from "../src/shared/log"
import { MIGRATIONS_FOLDER } from "../tests/integration/support"
import { type DemoPullRequest, serveGitHubDouble } from "./github-double"
import { configOf, createOwn, dropOwn, existsOwn, urlOf } from "./own-database"

const PENDING = 2
const DEMO = "beliefloop_demo"
const REPLAY = "beliefloop_demo_replay"
const PORT = Number(process.env.PORT ?? 3100)
const REPLAY_FILE = fileURLToPath(new URL("../evals/demo/replay.json", import.meta.url))
const WEB_DIR = fileURLToPath(new URL("../dist/web", import.meta.url))
const MODELS_FILE = new URL("../models.yaml", import.meta.url)

// Short enough to watch. Everything else is what a normal start uses.
const QUIET_SECONDS = 45
const settings = {
  ...DEFAULT_SETTINGS,
  batch: { ...DEFAULT_SETTINGS.batch, maxAgeMs: 3_000 },
  candidates: { ...DEFAULT_SETTINGS.candidates, quietMs: QUIET_SECONDS * 1_000 },
}

const gitRevision = () => Bun.spawnSync(["git", "rev-parse", "--short=12", "HEAD"], { cwd: import.meta.dir }).stdout.toString().trim()

async function start() {
  const isNew = !(await existsOwn(DEMO))
  if (isNew) await createOwn(DEMO)
  const { databaseUrl, memoryDatabaseUrl } = configOf(DEMO)
  Object.assign(process.env, { DATABASE_URL: databaseUrl, MEMORY_DATABASE_URL: memoryDatabaseUrl, HOST: "127.0.0.1", PORT: String(PORT) })
  const double = serveGitHubDouble(PORT + 1, isNew ? ["webLimit"] : ["webLimit", ...(await collected())])
  console.log(`The demo opens at http://127.0.0.1:${PORT}. Its GitHub is simulated at ${double.url}`)
  await runCli(["serve"], {
    settings,
    github: createGitHubReader({ apiUrl: double.url.origin }),
    session: { mode: ExecutionMode.Live, note: `Development demo with real models. The documents, the people and GitHub are invented. A question waits ${QUIET_SECONDS} seconds for its review instead of 10 minutes.` },
    log(event, fields) {
      logToConsole(event, fields)
      if (event !== "missing_secrets") return
      console.log("PENDING: the demo needs the key above. `bun run demo:replay` works without one.")
      process.exit(PENDING)
    },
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

type Row = Record<string, unknown>
type Snapshot = { capturedAt: string; revision: string; tables: Record<string, Row[]> }

// Judgments, searches, opened records, dispositions and usage stay, because the screens show them. What a model was sent
// and what it answered do not, and neither do the drafts that extraction worked on.
function sanitizeTrace(events: Row[]): Row[] {
  type Call = { callId?: string; operation?: string; model?: unknown }
  const callOf = ({ run_id, data }: Row) => `${run_id} ${(data as Call).callId}`
  const isStart = ({ name }: Row) => name === TraceEventName.CallStarted
  const isHidden = ({ data }: Row) => Boolean((data as Call).model) || (data as Call).operation?.startsWith("ingestion.")
  const hidden = new Set(events.filter(event => isStart(event) && isHidden(event)).map(callOf))
  return events.map(event => {
    if (event.name !== TraceEventName.CallStarted && event.name !== TraceEventName.CallEnded) return event
    if (!hidden.has(callOf(event))) return event
    return { ...event, data: { ...(event.data as object), ...(isStart(event) ? { input: "Left out of the replay" } : { output: null }) } }
  })
}

const FORBIDDEN = [/\bsk-[A-Za-z0-9_-]{16,}/, /\bBearer\s+\S/i, /proxy-injected/, /postgres(ql)?:\/\//, /reasoning_content/, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i]

function check({ tables }: Snapshot) {
  const documents = new Set<unknown>(Object.values(DOCUMENTS).map(({ name }) => name))
  const numbers = new Set<unknown>(Object.values(PULL_REQUESTS).map(({ number }) => number))
  const foreign = [
    ...(tables.intake_documents ?? []).filter(({ name }) => !documents.has(name)).map(({ name }) => `document ${name}`),
    ...(tables.intake_pull_requests ?? []).filter(({ number, repository }) => !numbers.has(number) || repository !== "example/harbor").map(({ repository, number }) => `${repository}#${number}`),
  ]
  if (foreign.length > 0) throw new Error(`Only the invented scenario may be captured. Found: ${foreign.join(", ")}`)
  const text = JSON.stringify(tables)
  const found = FORBIDDEN.flatMap(pattern => pattern.exec(text)?.[0].slice(0, 12) ?? [])
  if (found.length > 0) throw new Error(`The capture holds something that looks like a secret or an address: ${found.join(", ")}`)
  const pending = [...(tables.dispatches ?? []), ...(tables.intake_deliveries ?? [])].filter(({ state }) => state === "pending").length
  if (pending > 0) throw new Error(`${pending} tasks or deliveries are still pending. Capture a finished run.`)
}

async function capture() {
  if (!(await existsOwn(DEMO))) throw new Error("There is no demo to capture. Run demo:start and demo:walk first.")
  const sql = new SQL(urlOf(DEMO), { max: 1 })
  try {
    const names: { name: string }[] = await sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`
    const tables: Snapshot["tables"] = {}
    await sql.begin("isolation level repeatable read read only", async tx => {
      for (const { name } of names) {
        const [found] = await tx.unsafe(`select coalesce(json_agg(t), '[]')::text as rows from "${name}" t`)
        const rows = JSON.parse(found.rows) as Row[]
        tables[name] = name === "trace_events" ? sanitizeTrace(rows) : rows
      }
    })
    const snapshot: Snapshot = { capturedAt: new Date().toISOString(), revision: gitRevision(), tables }
    check(snapshot)
    // One row per line, so that a person can read it and a diff stays small.
    const lines = Object.entries(tables).map(([name, rows]) => ` ${JSON.stringify(name)}: [${rows.map(row => `\n  ${JSON.stringify(row)}`).join(",")}\n ]`)
    await Bun.write(REPLAY_FILE, `{"capturedAt": ${JSON.stringify(snapshot.capturedAt)}, "revision": ${JSON.stringify(snapshot.revision)}, "tables": {\n${lines.join(",\n")}\n}}\n`)
    logToConsole("demo_captured", { file: REPLAY_FILE, rows: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])) })
  } finally {
    await sql.close()
  }
}

async function restore({ tables }: Snapshot) {
  await dropOwn(REPLAY)
  await createOwn(REPLAY)
  await migrateDatabase(urlOf(REPLAY), MIGRATIONS_FOLDER)
  const sql = new SQL(urlOf(REPLAY), { max: 1 })
  try {
    await sql.begin(async tx => {
      // The rows were consistent when they were captured, so neither their order nor a trigger matters.
      await tx.unsafe("set local session_replication_role = replica")
      for (const [name, rows] of Object.entries(tables)) {
        await tx.unsafe(`truncate "${name}"`)
        await tx.unsafe(`insert into "${name}" overriding system value select * from json_populate_recordset(null::"${name}", $1::text::json)`, [JSON.stringify(rows)])
      }
    })
    const identities: { table: string; column: string }[] =
      await sql`select table_name as table, column_name as column from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`
    for (const { table, column } of identities) {
      await sql.unsafe(`select setval(pg_get_serial_sequence('"${table}"', '${column}'), (select coalesce(max("${column}"), 0) + 1 from "${table}"), false)`)
    }
  } finally {
    await sql.close()
  }
}

async function replay() {
  const file = Bun.file(REPLAY_FILE)
  if (!(await file.exists())) throw new Error("There is no captured run. Run demo:capture first.")
  const snapshot = (await file.json()) as Snapshot
  // No key, so that a call would fail even if something asked for one.
  const { profiles } = Bun.YAML.parse(await Bun.file(MODELS_FILE).text()) as { profiles: Record<string, { keyEnv?: string }> }
  for (const { keyEnv } of Object.values(profiles)) if (keyEnv) delete process.env[keyEnv]
  await restore(snapshot)
  const refuse = async () => {
    throw new OperationError(OperationErrorCode.Unavailable, "A replay asks no GitHub")
  }
  const app = await compose(configOf(REPLAY, PORT), {
    log: logToConsole,
    settings,
    github: { checkAccess: refuse, listPullRequests: refuse, readPullRequest: refuse },
    session: {
      mode: ExecutionMode.Replay,
      note: `Recorded on ${snapshot.capturedAt.slice(0, 10)} from build ${snapshot.revision} with real models and invented inputs. No model runs now. What you write goes to a throwaway copy: a new conclusion or document stays pending.`,
    },
  })
  // Unlike `serve`, this starts neither dispatch, collection, resolutions nor the projection, so nothing is computed.
  const http = createHttpApp(() => app.readiness(), { webDir: WEB_DIR, api: app.api })
  const server = Bun.serve({ hostname: "127.0.0.1", port: PORT, fetch: http.fetch })
  logToConsole("replaying", { url: server.url.href, capturedAt: snapshot.capturedAt, revision: snapshot.revision })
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
