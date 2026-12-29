// The server as a whole over a loss of what it needs and of itself. SIMULATED: the model, GitHub and the cognitive roles.
import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { githubDouble } from "../../scripts/github-double"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { admitEvidence, SIMULATED_KEY, simulatedModels } from "../simulated-services"
import type { ProcessOptions } from "./dispatch-process"
import { encoderA } from "./memory-support"
import { Cut, startProxy } from "./proxy"
import { fillQueue } from "./queue-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase, memoryUrlOf } from "./support"

// Nobody calls this. It tells `bun test --changed` what the process depends on, which a type alone does not.
export const spawned = () => import("./dispatch-process")

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

// While `isHolding`, the model and GitHub take every request and answer none.
let isHolding = false
const held = { model: 0, github: 0 }
const never = new Promise<Response>(() => {})
const github = githubDouble(["webLimit"])
const vendor = Bun.serve({
  port: 0,
  idleTimeout: 0,
  async fetch(request) {
    const { messages } = (await request.json()) as { messages: { content: string }[] }
    if (isHolding) return held.model++, never
    const content = JSON.stringify(messages.some(message => message.content.includes("Simulated")) ? { answer: "Yes" } : { beliefs: [] })
    return Response.json({ model: "served", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
  },
})
const double = Bun.serve({ port: 0, idleTimeout: 0, fetch: request => (isHolding ? (held.github++, never) : github.fetch(request)) })
afterAll(() => Promise.all([vendor.stop(true), double.stop(true)]))

// Each server is ahead of what is stored by at least the time that a batch of Beliefs waits.
const BATCH_MS = 2 * DEFAULT_SETTINGS.batch.maxAgeMs
const LEASES_MS = 60 * 60_000
const vendorUrl = `${vendor.url.origin}/v1`
const serve = (databaseUrl: string, simulation: Partial<ProcessOptions> = {}) =>
  spawnApp(
    { DATABASE_URL: databaseUrl, [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify({ vendorUrl, githubUrl: double.url.origin, ticketUrl: "http://127.0.0.1:1", clockAheadMs: BATCH_MS, ...simulation }) },
    ["tests/integration/dispatch-process.ts", "serve"],
  )

async function until(isSo: () => Promise<boolean> | boolean, what: string) {
  for (const end = Date.now() + 40_000; !(await isSo()); await Bun.sleep(50)) if (Date.now() > end) throw new Error(`Never came: ${what}`)
}
// Every kind of work that `fillQueue` left.
async function progressOf({ database: { db } }: Application) {
  const [row] = await db.execute(sql`select
    (select count(*)::int from intake_deliveries where state = 'pending') as deliveries,
    (select count(*)::int from intake_deliveries where state in ('admitted', 'empty')) as delivered,
    (select count(*)::int from ticket_resolutions where admission is null) as conclusions,
    (select count(*)::int from dispatches where state = 'pending') as tasks,
    (select count(*)::int from dispatches where state = 'completed') as completed`)
  return row!
}
const DONE = { deliveries: 0, delivered: 2, conclusions: 0, tasks: 0 }
const isDone = async (app: Application) => Bun.deepEquals({ ...(await progressOf(app)), completed: null }, { ...DONE, completed: null }) && Number((await progressOf(app)).completed) > 0
const claimsOf = async ({ database: { db } }: Application) =>
  (await db.execute<{ kind: string }>(sql`
    select 'collection' as kind from intake_repositories where claim is not null
    union all select 'delivery' from intake_deliveries where claim is not null
    union all select 'conclusion' from ticket_resolutions where claim is not null
    union all select 'task' from dispatches where claim is not null order by 1`)).map(({ kind }) => kind)

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
beforeEach(async () => {
  database = await createEmptyDatabase()
})
afterEach(() => database.drop())

test.each([
  ["before anything is prepared", /pg_advisory_lock/],
  ["during the migration", /CREATE TABLE/],
])("a Memory database that falls silent %s does not keep the server from starting with Core", async (_, message) => {
  const proxy = await startProxy(memoryUrlOf(database.url))
  proxy.break(Cut.Silence, message)
  const logged: [string, unknown][] = []
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: proxy.url, host: "127.0.0.1", port: 0 },
    { log: (event, fields) => void logged.push([event, fields]), settings: { ...DEFAULT_SETTINGS, databaseCallMs: 1_000, databaseCloseMs: 100 }, modelDefaults: simulatedModels("http://127.0.0.1:1"), encoder: encoderA() },
  )
  try {
    expect(logged).toContainEqual(["memory_unavailable", expect.objectContaining({ code: "unavailable", retryable: true })])
    expect((await admitEvidence(app.core, "evidence")).watermark).toBe(1)
    expect(await app.readiness()).toMatchObject({ ready: false, core: { ready: true }, memory: { ready: false } })
  } finally {
    await app.close()
    proxy.stop()
  }
})

test("a server that is killed with every kind of work under way does all of it after the leases", async () => {
  const { app } = await fillQueue(database.url, vendorUrl, double.url.origin)
  try {
    isHolding = true
    Object.assign(held, { model: 0, github: 0 })
    const killed = serve(database.url)
    const everything = ["collection", "conclusion", "delivery", "task"]
    await until(async () => held.model >= 3 && held.github >= 1 && Bun.deepEquals([...new Set(await claimsOf(app))], everything), "a claim of each kind")
    await killed.exit("SIGKILL")
    isHolding = false
    expect([...new Set(await claimsOf(app))]).toEqual(everything)
    const commits = (await app.core.read({ after: 0, limit: 100 })).length

    const next = serve(database.url, { clockAheadMs: LEASES_MS })
    await until(() => isDone(app), "the end of all work")
    expect((await next.exit("SIGTERM")).code).toBe(0)
    expect(await claimsOf(app)).toEqual([])
    // One inference for each task, and nothing twice.
    const { completed } = await progressOf(app)
    expect((await app.core.read({ after: 0, limit: 100 })).length).toBe(commits + Number(completed))
  } finally {
    isHolding = false
    await app.close()
  }
})

test("a server whose databases are gone for a while keeps running, says so once for each kind of work, and then does all of it", async () => {
  const { app } = await fillQueue(database.url, vendorUrl, double.url.origin)
  const proxy = await startProxy(database.url)
  try {
    // It starts and then loses each connection at its next message.
    const server = serve(proxy.url)
    const origin = await server.waitUntilListening()
    proxy.break(Cut.Request, /./s)
    const kinds = ["dispatch_interrupted", "sources_interrupted", "resolutions_not_processed", "notifications_not_delivered", "projection_sync_failed"]
    await Promise.all(kinds.map(kind => server.waitFor(kind)))
    const probe = await fetch(`${origin}/readyz`)
    expect([probe.status, await probe.json()]).toMatchObject([503, { core: { ready: false, database: "unreachable" }, memory: { ready: false } }])

    proxy.repair()
    await until(() => isDone(app), "the end of all work")
    expect((await fetch(`${origin}/readyz`)).status).toBe(200)
    const { code, output } = await server.exit("SIGTERM")
    expect(code).toBe(0)
    for (const kind of kinds) expect([kind, output.split(`"event":"${kind}"`).length - 1]).toEqual([kind, 1])
    for (const secret of ["sk-simulated", "beliefloop:beliefloop"]) expect(output).not.toContain(secret)
  } finally {
    await app.close()
    proxy.stop()
  }
})
