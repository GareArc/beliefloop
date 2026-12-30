import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SESSION_COOKIE } from "@beliefloop/contracts/http"
import { compose } from "../../src/composition"
import type { Database } from "../../src/infrastructure/postgres/database"
import { dispatchCursor, dispatches } from "../../db/core/schema/dispatch"
import { members, memberSessions } from "../../db/core/schema/members"
import { createSessionTokens } from "../../src/infrastructure/secrets"
import { ConfigurationError } from "../../src/shared/config"
import { admitEvidence, SIMULATED_KEY } from "../simulated-services"
import { accepted, fakeVendor, status } from "../unit/models/support"
import { createStoredCore } from "./canonical"
import type { ProcessOptions } from "./dispatch-process"
import { spawnApp } from "./spawn-app"
import { createMigratedDatabase, SIGN_IN_ENVIRONMENT } from "./support"
import { LOCAL_EMBEDDING } from "../../src/infrastructure/models"

// Nobody calls this. It tells `bun test --changed` what the process depends on, which a type alone does not.
export const spawned = () => import("./dispatch-process")

setDefaultTimeout(15_000)

const vendor = fakeVendor()
// No candidate is due in these tests, so nothing is handed over.
const ticketServer = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 500 }) })
afterAll(() => ticketServer.stop(true))

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeEach(async () => {
  migrated = await createMigratedDatabase()
})
afterEach(() => migrated.drop())

// The headers of a member who signed in earlier, written as the sign-in stores it.
async function sessionIn({ db }: Database): Promise<Record<string, string>> {
  const [token, now, later] = ["simulated-token", new Date().toISOString(), new Date(Date.now() + 60_000).toISOString()]
  await db.insert(members).values({ id: "member-1", issuer: "https://accounts.example.com", subject: "1", email: "ada@example.com", googleName: "Ada Osei", role: "member", firstSignedInAt: now, lastSignedInAt: now })
  await db.insert(memberSessions).values({ id: createSessionTokens(SIGN_IN_ENVIRONMENT.SESSION_SECRET).idOf(token), publicId: crypto.randomUUID(), memberId: "member-1", createdAt: now, expiresAt: later })
  return { Cookie: `${SESSION_COOKIE}=${token}` }
}

const real = (...command: string[]) => spawnApp({ DATABASE_URL: migrated.url }, ["src/main.ts", ...command])
const simulated = (...command: string[]) => {
  const simulation: ProcessOptions = { vendorUrl: vendor.url, ticketUrl: ticketServer.url.href }
  const environment = { DATABASE_URL: migrated.url, [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify(simulation) }
  return spawnApp(environment, ["tests/integration/dispatch-process.ts", ...command])
}
const dispatched = async () => ({
  cursor: (await migrated.database.db.select().from(dispatchCursor))[0]!.watermark,
  tasks: (await migrated.database.db.select().from(dispatches)).map(({ state }) => state),
})

test("without a model key the server starts, dispatch halts and says so, and the evidence keeps waiting", async () => {
  await admitEvidence(createStoredCore(migrated.database), "evidence")

  const app = real()
  expect((await fetch(`${await app.waitUntilListening()}/readyz`)).status).toBe(200)
  const served = await app.exit("SIGTERM")
  expect(served.code).toBe(0)
  // A model is a setting of the product, so the environment lacks nothing.
  expect(served.output).not.toContain("DEEPSEEK_API_KEY")

  const { code, output } = await real("drain").exit()
  expect(code).toBe(1)
  expect(output).toContain(`"event":"dispatch_halted"`)
  expect(output).toContain(`"completed":0,"failed":0,"pending":2,"halted":true`)
  // One for the Investigator and one for the discovery of the Skeptic.
  expect(await dispatched()).toEqual({ cursor: 1, tasks: ["pending", "pending"] })
}, 60_000)

test("with background work off or reduced, the server and a drain start less of it, and what was left waits", async () => {
  await admitEvidence(createStoredCore(migrated.database), "evidence")
  const start = (work: string, ...command: string[]) => spawnApp({ DATABASE_URL: migrated.url, BACKGROUND_WORK: work }, ["src/main.ts", ...command])

  const app = start("off")
  const url = await app.waitUntilListening()
  const session = await sessionIn(migrated.database)
  expect(await (await fetch(`${url}/api/session`, { headers: session })).json()).toMatchObject({ mode: "live", modeNote: expect.stringContaining("background work is off") })
  expect(await app.waitFor("background_work_limited")).toMatchObject({ mode: "off", note: expect.stringContaining("background work is off") })
  // Dispatch reads the Commit Log with its first poll, so this is long enough to see that it does not run.
  await Bun.sleep(1_500)
  expect((await app.exit("SIGTERM")).code).toBe(0)
  expect(await dispatched()).toEqual({ cursor: 0, tasks: [] })

  // Only the Investigator takes the Seed. Without a model key it stays pending.
  expect((await start("reduced", "drain").exit()).output).toContain(`"dispatch_halted"`)
  expect(await dispatched()).toEqual({ cursor: 1, tasks: ["pending"] })
}, 60_000)

test.each([
  ["an unknown command", ["constructor"]],
  ["no task", ["investigate", "--seed", "B-1"]],
  ["no seed", ["investigate", "--task", "manual-1"]],
  ["an empty seed", ["investigate", "--task", "manual-1", "--seed", ""]],
  ["a repeated seed", ["investigate", "--task", "manual-1", "--seed", "B-1", "--seed", "B-1"]],
  ["an unknown option", ["investigate", "--task", "manual-1", "--sed", "B-1"]],
])("%s is refused before anything starts", async (_, command) => {
  const { code, output } = await simulated(...command).exit()
  expect(code).toBe(1)
  expect(output).toContain(`"event":"startup_failed"`)
})

test("a port in use is named at the start", async () => {
  const occupant = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = String(occupant.port)
  const { code, output } = await spawnApp({ DATABASE_URL: migrated.url, PORT: port }).exit()
  await occupant.stop(true)
  expect(code).toBe(1)
  expect(output).toContain(`"event":"startup_failed","error":"StartupError","code":"EADDRINUSE"`)
  expect(output).toContain(`Cannot listen on 127.0.0.1:${port}`)
  expect(output).not.toContain("listening")
})

test("an invalid model configuration stops the start before the database is touched", async () => {
  const config = {
    databaseUrl: "postgres://user:hunter2@127.0.0.1:1/app",
    memoryDatabaseUrl: "postgres://user:hunter2@127.0.0.1:1/app_memory",
    host: "127.0.0.1",
    port: 0,
  }
  const started = compose(config, { log: () => {}, modelDefaults: { profiles: {}, generation: "missing", embedding: LOCAL_EMBEDDING } })
  await expect(started).rejects.toBeInstanceOf(ConfigurationError)
})

test("the server dispatches on its own, and a manual task uses the same services", async () => {
  const { changes } = await admitEvidence(createStoredCore(migrated.database), "evidence", 100)
  vendor.reply(...Array.from({ length: 11 }, () => accepted()))
  const app = simulated("serve")
  await app.waitUntilListening()
  await app.waitFor("attempt_settled")
  expect((await app.exit("SIGTERM")).code).toBe(0)
  expect((await dispatched()).tasks).toHaveLength(10)
  // The whole output, so that a failure says what went wrong.
  expect(await simulated("drain").exit()).toMatchObject({ code: 0 })
  expect(await dispatched()).toEqual({ cursor: 11, tasks: Array(10).fill("completed") })

  const { belief_id } = changes[0]!.belief
  const manual = ["investigate", "--task", "manual-1", "--seed", belief_id]
  expect(await simulated(...manual).exit()).toMatchObject({ code: 0, output: expect.stringContaining(`"event":"investigated"`) })
  vendor.reply(status(400))
  const failed = await simulated("investigate", "--task", "manual-2", "--seed", belief_id).exit()
  expect(failed).toMatchObject({ code: 1, output: expect.stringContaining(`"event":"investigation_failed"`) })
}, 30_000)

test("the sources command configures repositories and documents, and says what it cannot do", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sources-"))
  const file = (name: string, text: string) => Bun.write(join(directory, name), text).then(() => join(directory, name))
  try {
    const rules = await file("rules.md", "# Rules\n")
    const run = (...command: string[]) => real("sources", ...command).exit()
    expect(await run("add", "Example/Harbor")).toMatchObject({ code: 0, output: expect.stringContaining(`"repository":"example/harbor"`) })
    expect(await run("disable", "example/harbor")).toMatchObject({ code: 0, output: expect.stringContaining(`"enabled":false`) })
    expect(await run("sync", "example/harbor")).toMatchObject({ code: 1, output: expect.stringContaining("is disabled") })
    expect(await run("archive", "example/harbor")).toMatchObject({ code: 0, output: expect.stringMatching(/"archivedAt":"\d/) })
    expect(await run("enable", "example/harbor")).toMatchObject({ code: 1, output: expect.stringContaining("Restore it first") })
    expect(await run("restore", "example/harbor")).toMatchObject({ code: 0, output: expect.stringContaining(`"enabled":false,"continuousSync":true,"archivedAt":null`) })
    expect(await run("preview", rules)).toMatchObject({ code: 0, output: expect.stringContaining(`"event":"document_preview"`) })
    expect(await run("preview", await file("rules.pdf", "%PDF"))).toMatchObject({ code: 1, output: expect.stringContaining(`"code":"unsupported_capability"`) })
    // Without a model key the document waits.
    expect(await run("upload", rules, "--guidance")).toMatchObject({ code: 1, output: expect.stringContaining(`"pending":1,"halted":true`) })
    const { output } = await run("list")
    expect(output).toContain(`"webhooks":false`)
    expect(output).toContain(`"name":"rules.md","guidance":true`)
    for (const command of [[], ["constructor"], ["add"], ["sync", "example/harbor", "--guidance"], ["retry", "rules.md"]]) {
      expect(await run(...command)).toMatchObject({ code: 1, output: expect.stringContaining("Usage: sources") })
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
