// Material that waits for the first model, and who may start to pay for it. SIMULATED: the vendor, which counts what it is
// asked, GitHub and the cognitive roles of the servers. The servers are processes of their own with all of their background work.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { WAITING_FOR_START } from "@beliefloop/contracts/http"
import { sql } from "drizzle-orm"
import { CONCLUSIONS } from "../../evals/development/scenario"
import { githubDouble } from "../../scripts/github-double"
import type { Database } from "../../src/infrastructure/postgres/database"
import { DEFAULT_SETTINGS } from "../../src/composition"
import type { ProcessOptions } from "./dispatch-process"
import { holdWrite } from "./held-write"
import { startProcess } from "./operational-support"
import { fillQueue } from "./queue-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase } from "./support"

// Nobody calls this. It tells `bun test --changed` what the process depends on, which a type alone does not.
export const spawned = () => import("./dispatch-process")

setDefaultTimeout(60_000)
const SETTINGS_KEY = "simulated-settings-key-of-32-characters"
// Has a value only where a test gives it one.
const FIRST_KEY = "SIMULATED_FIRST_KEY"
// Beliefs do not wait for a full batch.
const settings = { batch: { ...DEFAULT_SETTINGS.batch, maxAgeMs: 0 } }
// Longer than any interval at which the server looks for documents, conclusions and Beliefs.
const WATCHED_MS = 6_000

const rowsOf = async ({ db }: Pick<Database, "db">, query: string) => Array.from(await db.execute(sql.raw(query)))

const asked: { key: string | null; prompt: string }[] = []
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    const { messages } = (await request.json()) as { messages: { content: string }[] }
    const prompt = messages.map(({ content }) => content).join("\n")
    asked.push({ key: request.headers.get("authorization"), prompt })
    const content = JSON.stringify(prompt.includes("Simulated") ? { answer: "Yes" } : { beliefs: [] })
    return Response.json({ model: "served", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
  },
})
const github = Bun.serve({ port: 0, fetch: githubDouble(["webLimit"]).fetch })
afterAll(() => Promise.all([vendor.stop(true), github.stop(true)]))
const vendorUrl = `${vendor.url.origin}/v1`

let ends: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
  asked.length = 0
})

async function arrange() {
  const { url, drop } = await createEmptyDatabase()
  ends.push(drop)
  const { app } = await fillQueue(url, vendorUrl, github.url.origin)
  ends.push(() => app.close())
  async function serve(key?: string) {
    const simulation: ProcessOptions = { vendorUrl, githubUrl: github.url.origin, ticketUrl: "http://127.0.0.1:1", hashesWords: true, keyEnv: FIRST_KEY, settings }
    const server = spawnApp({ DATABASE_URL: url, BACKGROUND_WORK: "full", SETTINGS_ENCRYPTION_KEY: SETTINGS_KEY, [FIRST_KEY]: key, SIMULATION: JSON.stringify(simulation) }, ["tests/integration/dispatch-process.ts", "serve"])
    ends.push(() => server.exit("SIGKILL"))
    await server.waitUntilListening()
    return server
  }
  const progress = async () => {
    const [row] = await rowsOf(app.database, `select
      (select count(*)::int from intake_deliveries where settled_at is not null) as deliveries,
      (select count(*)::int from ticket_resolutions where admission is not null) as conclusions,
      exists (select from dispatches where state = 'completed') and not exists (select from dispatches where state <> 'completed') as "isInvestigated"`)
    return row!
  }
  const DONE = { deliveries: 2, conclusions: 1, isInvestigated: true }
  async function untilDone() {
    for (const end = Date.now() + 30_000; Date.now() < end && !Bun.deepEquals(await progress(), DONE); ) await Bun.sleep(100)
    expect(await progress()).toEqual(DONE)
  }
  return { url, app, serve, progress, untilDone }
}

const PROVIDER = "/api/settings/models/providers/deepseek/credential"
async function admin(databaseUrl: string) {
  const process = await startProcess(databaseUrl, vendorUrl, { settingsKey: SETTINGS_KEY, key: FIRST_KEY })
  ends.push(() => process.app.close())
  const store = (expectedVersion: number, credential: object = { action: "replace", value: "sk-stored" }) => process.send("PUT", PROVIDER, "alex", { expectedVersion, credential })
  return { ...process, store, state: () => process.app.paidCalls.state(), resume: () => process.send("POST", "/api/runtime/paid-calls/resume") }
}
// How often the vendor read each kind of the material that waited. Dream shows the same evidence beside it.
const readings = () => ["Its files never pass the virus scanner", "+max_attachment_mb: 50", CONCLUSIONS.scoped.text].map(text => asked.filter(({ prompt }) => prompt.includes('"properties":{"beliefs":{') && prompt.includes(text)).length)

test("material that was accepted without a model stays unpaid after the first key, in every server and after a restart, until somebody starts it", async () => {
  const { url, serve, progress, untilDone } = await arrange()
  const [first, second] = [await serve(), await serve()]
  const { store, state, resume } = await admin(url)
  expect((await store(0)).status).toBe(200)
  expect(await state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })
  await second.exit("SIGTERM")
  await serve()
  await Bun.sleep(WATCHED_MS)
  expect(asked).toEqual([])
  expect(await progress()).toEqual({ deliveries: 0, conclusions: 0, isInvestigated: false })

  expect((await resume()).status).toBe(200)
  await untilDone()
  expect(readings()).toEqual([1, 1, 1])
  expect(new Set(asked.map(({ key }) => key))).toEqual(new Set(["Bearer sk-stored"]))
  const { output } = await first.exit("SIGTERM")
  for (const secret of ["sk-stored", "virus scanner", CONCLUSIONS.scoped.text]) expect(output).not.toContain(secret)
})

test("a key in the environment of the next start is the word of the operator, so the material that waited is read at once", async () => {
  const { app, serve, untilDone } = await arrange()
  const without = await serve()
  await Bun.sleep(WATCHED_MS)
  await without.exit("SIGTERM")
  expect(asked).toEqual([])
  await serve("sk-environment")
  await untilDone()
  expect(await app.paidCalls.state()).toMatchObject({ isPaused: false })
  expect(readings()).toEqual([1, 1, 1])
})

test("the pause is there before the key, so a death between the two leaves no key that anybody could use", async () => {
  const { url, drop } = await createEmptyDatabase()
  ends.push(drop)
  const { app, store, state, resume } = await admin(url)
  const held = await holdWrite(url, "settings", "new.area = 'models'")
  const lost = store(0)
  await held.reached()
  expect(await state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })
  const stored = () => rowsOf(app.database, "select version from settings where area = 'models'")
  expect(await stored()).toEqual([])
  await held.lose()
  expect((await lost).status).toBeGreaterThanOrEqual(500)
  expect(await stored()).toEqual([])
  expect(await state()).toMatchObject({ isPaused: true })

  // The same request again works, and the last key that is removed and stored again waits for another start.
  expect((await store(0)).status).toBe(200)
  await resume()
  expect(await state()).toMatchObject({ isPaused: false })
  expect((await store(1, { action: "clear" })).status).toBe(200)
  expect(await state()).toMatchObject({ isPaused: false })
  expect((await store(2)).status).toBe(200)
  expect(await state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })
  expect(asked).toEqual([])
})
