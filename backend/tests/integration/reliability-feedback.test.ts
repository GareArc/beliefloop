// What a killed process leaves behind of a conclusion, and what people can do with findings and documents while Memory
// cannot answer. The processes and PostgreSQL are real. The vendor of the model is a SIMULATED local server.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ReadStatus } from "@beliefloop/contracts"
import { SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { DEFAULT_SETTINGS } from "../../src/composition/options"
import { ControlledClock } from "../clock"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { streamed } from "../streaming-vendor"
import { completion, fakeVendor } from "../unit/models/support"
import { Boundary, type ProcessOptions } from "./intake-process"
import { conclude, createFinding, discuss, NOTIFIED, publishedBy, TWO_DEFAULTS } from "./interaction-support"
import { ControlledEncoder, encoderA } from "./memory-support"
import { documentOf, startProcess } from "./operational-support"
import { spawnApp } from "./spawn-app"
import { administer, createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(30_000)
process.env[SIMULATED_KEY] = "sk-simulated"
// Nobody calls this. See `spawned` in spawn-app.ts.
export const spawned = () => import("./intake-process")

const AFTER_LEASE_MS = 2 * DEFAULT_SETTINGS.handoffLeaseMs
const vendor = fakeVendor()
const twoDefaults = completion({ content: JSON.stringify({ beliefs: TWO_DEFAULTS }) })

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let encoder: ControlledEncoder
let observer: Awaited<ReturnType<typeof startProcess>>
beforeEach(async () => {
  vendor.received.length = 0
  database = await createEmptyDatabase()
  encoder = new ControlledEncoder(encoderA())
  observer = await startProcess(database.url, vendor.url, { clock: new ControlledClock(Date.now() - 60_000), encoder })
})
afterEach(async () => {
  encoder.open()
  await observer.app.close()
  await database.drop()
})

const serve = (options: Partial<ProcessOptions> = {}) =>
  spawnApp({ DATABASE_URL: database.url, [SIMULATED_KEY]: "sk-simulated", BACKGROUND_WORK: "off", SIMULATION: JSON.stringify({ vendorUrl: vendor.url, ...options }) }, ["tests/integration/intake-process.ts"])

async function findingOf(name: string) {
  const { app } = observer
  const finding = await createFinding(app.database, name)
  return publishedBy(app.interaction, await finding.approve(NOTIFIED))
}
// Conclusions are taken up in the order in which they came.
async function concluded(name: string) {
  const { interaction } = observer.app
  observer.clock.advance(1_000)
  const ticket = await findingOf(name)
  await discuss(interaction, ticket.id)
  await conclude(interaction, ticket.id)
  return ticket
}
const inspected = async (ticketId: string) => {
  const found = await observer.app.interaction.inspect(ticketId)
  if (found.status !== ReadStatus.Ok) throw new Error(found.status)
  return found.value
}
// The Beliefs of each commit that a conclusion made.
const fromConclusions = async () => {
  const rows = await observer.app.database.db.execute<{ beliefs: number }>(sql`select count(*)::int as beliefs from commits join beliefs on created_watermark = watermark where actor_id = 'human-provider' group by watermark`)
  return rows.map(({ beliefs }) => beliefs)
}

// Answers what is asked before, and then holds the process until it is killed.
async function killWhileItAsks(...before: ReturnType<typeof completion>[]) {
  const asked = Promise.withResolvers<void>()
  vendor.reply(...before, () => (asked.resolve(), new Promise<Response>(() => {})), twoDefaults, twoDefaults)
  const dying = serve()
  await asked.promise
  await dying.exit("SIGKILL")
}
async function serveUntilProcessed(options: Partial<ProcessOptions> = {}) {
  const app = serve(options)
  await app.waitFor("resolution_processed")
  expect((await app.exit("SIGTERM")).code).toBe(0)
}

test.each([
  ["while the model is asked", undefined, { calls: 2, committed: 0 }],
  ["once the model answered", Boundary.Answered, { calls: 2, committed: 0 }],
  ["once its Beliefs are committed", Boundary.Committed, { calls: 1, committed: 1 }],
])("a process that is killed %s admits a conclusion once and holds up no other", async (_, diesAfter, { calls, committed }) => {
  const [first, second] = [await concluded("first"), await concluded("second")]
  const { ticket, discussion, resolution } = await inspected(first.id)
  if (diesAfter) {
    vendor.reply(twoDefaults, twoDefaults, twoDefaults)
    await serve({ diesAfter }).exit()
  } else await killWhileItAsks()
  expect(await fromConclusions()).toEqual(Array(committed).fill(2))
  expect(await inspected(first.id)).toMatchObject({ intake: { admission: null }, processing: { attempts: 1 } })

  // The other one goes on at once. The first waits until the lease of the dead process is over.
  await serveUntilProcessed()
  expect(await inspected(second.id)).toMatchObject({ intake: { admission: { status: "admitted" } } })
  expect(await inspected(first.id)).toMatchObject({ intake: { admission: null } })
  await serveUntilProcessed({ clockAheadMs: AFTER_LEASE_MS })
  // The question, its evidence, the discussion and the conclusion are what they were.
  expect(await inspected(first.id)).toMatchObject({ ticket, discussion, resolution, intake: { admission: { status: "admitted" } }, processing: { attempts: 2 } })
  expect(await fromConclusions()).toEqual([2, 2])
  expect(vendor.received).toHaveLength(calls + 1)
})

test("a process that is killed between two conclusions does not admit the first again", async () => {
  const [first, second] = [await concluded("first"), await concluded("second")]
  await killWhileItAsks(twoDefaults)
  expect(await inspected(first.id)).toMatchObject({ intake: { admission: { status: "admitted" } }, processing: { attempts: 1 } })
  await serveUntilProcessed({ clockAheadMs: AFTER_LEASE_MS })
  expect(await inspected(first.id)).toMatchObject({ processing: { attempts: 1 } })
  expect(await inspected(second.id)).toMatchObject({ intake: { admission: { status: "admitted" } }, processing: { attempts: 2 } })
  expect(await fromConclusions()).toEqual([2, 2])
  expect(vendor.received).toHaveLength(3)
})

test("an answer of the assistant whose process is killed ends as failed after a restart, and the question can be asked again", async () => {
  const PATH = "/api/me/assistant/conversations"
  const { id } = (await observer.send("POST", PATH, "robin", { title: null })).body.conversation
  const asked = Promise.withResolvers<void>()
  vendor.reply(() => (asked.resolve(), new Promise<Response>(() => {})))
  const askAt = async (server: ReturnType<typeof serve>) =>
    fetch(`${await server.waitUntilListening()}${PATH}/${id}/messages`, { method: "POST", headers: { [SIMULATED_MEMBER_HEADER]: "robin", "Content-Type": "application/json" }, body: JSON.stringify({ text: "Is there a limit?" }) })
  const dying = serve()
  const answering = askAt(dying)
    .then(response => response.text())
    .catch(() => {})
  await asked.promise
  await dying.exit("SIGKILL")
  await answering
  const read = async () => (await observer.send("GET", `${PATH}/${id}`, "robin")).body
  expect(await read()).toMatchObject({ conversation: { isAnswering: true }, messages: [{ text: "Is there a limit?" }, { state: "running" }] })

  const next = serve({ clockAheadMs: 60_000 })
  expect(await next.waitFor("assistant_answers_recovered")).toMatchObject({ answers: 1 })
  expect(await read()).toMatchObject({ conversation: { isAnswering: false }, messages: [{ text: "Is there a limit?" }, { state: "failed", failure: { code: "unavailable", retryable: true } }] })
  expect(vendor.received).toHaveLength(1)

  // First it looks for records, then it writes.
  vendor.reply(completion({ content: '{"ready":true}' }), streamed(["Yes."], {}))
  const again = await askAt(next)
  expect(again.status).toBe(200)
  await again.text()
  expect((await next.exit("SIGTERM")).code).toBe(0)
  expect(await read()).toMatchObject({ conversation: { isAnswering: false }, messages: [{}, { state: "failed" }, { text: "Is there a limit?" }, { state: "completed", text: "Yes." }] })
  expect(vendor.received).toHaveLength(3)
})

describe("findings, comments, conclusions and documents work", () => {
  const work = async () => {
    const { app, send } = observer
    const [open, ended] = [await findingOf("open"), await concluded("ended")]
    vendor.reply(twoDefaults, completion({ content: JSON.stringify({ beliefs: [extracted({ evidence: [{ lines: "L2", quote: "Exports are written as CSV." }] })] }) }))
    expect((await send("GET", "/api/findings")).body.items.map(({ id }: { id: string }) => id)).toEqual(expect.arrayContaining([open.id, ended.id]))
    expect((await send("POST", `/api/tickets/${open.id}/comments`, "robin", { text: "I ask the team." })).status).toBe(200)
    expect(await send("GET", `/api/tickets/${open.id}`)).toMatchObject({ status: 200, body: { discussion: [{}] } })
    expect(await app.interaction.processResolutions()).toMatchObject([{ ticketId: ended.id, admission: { status: "admitted" } }])
    await app.sources.addDocument(documentOf("export.md"))
    expect(await app.sources.drain()).toMatchObject({ admitted: 1, failed: 0, pending: 0 })
    expect((await send("GET", "/api/documents/export.md")).status).toBe(200)
  }

  test("while the Memory database is gone", async () => {
    await administer(`drop database if exists ${new URL(memoryUrlOf(database.url)).pathname.slice(1)} with (force)`)
    await work()
  })

  test("while the index is rebuilt, which then holds what came in meanwhile", async () => {
    const { app } = observer
    await app.memoryStorage.prepare()
    await findingOf("indexed")
    encoder.hold()
    const rebuilding = app.memory.sync.rebuild()
    await work()
    expect(encoder.texts).toEqual([])
    encoder.open()
    await rebuilding
    await app.memory.sync.catchUp()
    const { hits } = await app.memory.read.search({ text: "Exports are written as CSV" }, { outsideRun: true })
    expect(hits.length).toBeGreaterThan(0)
  })
})
