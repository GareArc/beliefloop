// What a process that dies in the middle of a check leaves of it. SIMULATED: the vendor plays back the answers, and the
// encoder hashes words. Sources, Lifecycle, Dream, Trace and the killed processes are real.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type ModelMessage, MutationStatus, MutationType, ReadStatus, refOf } from "@beliefloop/contracts"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { as, draft } from "../contract/examples"
import { extracted } from "../ingestion-harness"
import { keyOf } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import type { ProcessOptions } from "./dispatch-process"
import { holdWrite } from "./held-write"
import { encoderA } from "./memory-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase, memoryUrlOf } from "./support"

// Nobody calls this. It tells `bun test --changed` what the process depends on, which a type alone does not.
export const spawned = () => import("./dispatch-process")

setDefaultTimeout(30_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const OLD = "Uploads may be 100 MB at most"
const NEW = "Uploads may be 200 MB at most"
// No sample, so that a test sees every call that guidance costs, and no wait before a repetition.
const maintenance = { ...DEFAULT_SETTINGS.maintenance, sample: 0, retryDelayMs: 0 }

const vendor = fakeVendor()
const requests = () => vendor.received.length
type Reply = Parameters<typeof vendor.reply>[0]
const replying = (write: (messages: ModelMessage[]) => object | Promise<object>): Reply => async request => {
  const { messages } = (await request.json()) as { messages: ModelMessage[] }
  const output = await write(messages.filter(({ role }) => role === "user"))
  return completion({ content: JSON.stringify(output) }, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })(request)
}
const stating = (claim: string) => replying(() => ({ beliefs: [extracted({ claim, subject: "Uploads", aspect: "Size", scope: "All uploads", evidence: [{ lines: "L1", quote: claim }] })] }))
const raising = (reason: string, meanwhile: () => Promise<unknown> = async () => {}) =>
  replying(async messages => {
    await meanwhile()
    return { rationale: reason, retire: [{ record: keyOf(messages, OLD), by: "S1", because: "new_version", scope: "same", reason }] }
  })
const losing = replying(() => ({ rationale: "Gone", retire: [{ record: "S1", because: "lost_premise", reason: "The limit that it names is gone" }] }))

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
})

// The second version of a guidance document waits for Dream. An inference rests on the rule of the first one.
async function arrange() {
  const database = await createEmptyDatabase()
  ends.push(() => database.drop())
  const start = async (): Promise<Application> => {
    const app = await compose(
      { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
      { log: () => {}, settings: { ...DEFAULT_SETTINGS, maintenance }, modelDefaults: simulatedModels(vendor.url), encoder: encoderA() },
    )
    ends.push(() => app.close())
    return app
  }
  const app = await start()
  const { sources, core } = app
  const read = async (version: number, claim: string) => {
    vendor.reply(stating(claim))
    if (version === 1) await sources.addDocument({ name: "uploads.md", content: claim })
    else await sources.addVersion({ name: "uploads.md", content: claim })
    expect(await sources.drain()).toMatchObject({ admitted: 1 })
    return refOf((await sources.cognitionOf({ document: "uploads.md", version }))!.beliefs[0]!)
  }
  const older = await read(1, OLD)
  const mutation = { type: MutationType.Create, draft: draft({ claim: "Imports pass by the upload limit", kind: "inferred", basis: { source_refs: [], premise_refs: [older], reason: "Simulated" } }) }
  const inferred = await core.commit({ operation_id: "infer", ...as(ActorKind.Investigator), causes: [], mutations: [mutation] }, as(ActorKind.Investigator))
  if (inferred.status !== MutationStatus.Committed) throw new Error(inferred.status)
  const newer = await read(2, NEW)
  await app.memory.sync.catchUp()
  await sources.setGuidance("uploads.md", true)
  await sources.acknowledge({ document: "uploads.md", version: 1 })
  const inference = inferred.commit.changes[0]!.belief
  return { url: database.url, start, app, older, newer, inference }
}
type Arranged = Awaited<ReturnType<typeof arrange>>

const maintain = (databaseUrl: string) => {
  const simulation: ProcessOptions = { vendorUrl: vendor.url, ticketUrl: "http://127.0.0.1:1", settings: { maintenance }, hashesWords: true }
  return spawnApp({ DATABASE_URL: databaseUrl, [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify(simulation) }, ["tests/integration/dispatch-process.ts", "maintain"])
}
const byDream = async ({ core }: Application) => (await core.read({ after: 0, limit: 100 })).filter(({ commit }) => commit.actor.kind === ActorKind.Dream).map(({ commit }) => commit.changes)
const waiting = async ({ sources }: Application) => (await sources.pendingMaintenance()).length
async function expectMaintained({ app, older, newer, inference }: Arranged, reason: string) {
  expect(await waiting(app)).toBe(0)
  expect(await byDream(app)).toEqual([[{ type: MutationType.Retire, belief: older }], [{ type: MutationType.Retire, belief: inference }]])
  expect(await app.core.get(older)).toMatchObject({ status: ReadStatus.Ok, value: { claim: OLD, state: "retired", retirement: { reason, replaced_by: newer } } })
}

// Where the process dies, and how many answers of the vendor the whole check then takes. The two that it needs are for the rule
// and for the inference that rests on it.
const endOf = (retired: string) => `new.name = 'call.ended' and new.data::text like '%"result":"retired"%' and new.data::text like '%${retired}%'`
const BOUNDARIES: [string, string, (arranged: Arranged) => string, number][] = [
  ["the answer, before the decision is recorded", "trace_events", () => "new.name = 'maintenance.recorded'", 3],
  ["the recorded decision, before the retirement", "beliefs", () => "new.retired_watermark is not null", 2],
  ["the retirement, before its outcome is recorded", "trace_events", ({ older }) => endOf(older.belief_id), 2],
  ["the outcome, before what rested on the rule is looked at", "trace_events", ({ inference }) => `new.name = 'call.started' and new.data::text like '%dream.maintain%${inference.belief_id}%'`, 2],
  ["the retirement of the inference, before its outcome is recorded", "trace_events", ({ inference }) => endOf(inference.belief_id), 2],
  ["every outcome, before the version is acknowledged", "intake_document_versions", () => "new.maintained_at is not null", 2],
]
test.each(BOUNDARIES)("killed after %s, a check is finished by the next process, and each change is written once", async (_, table, when, calls) => {
  const arranged = await arrange()
  const { url, app } = arranged
  const before = requests()
  const answers = [raising("The limit was raised"), losing]
  vendor.reply(...(calls === 3 ? [answers[0]!, ...answers] : answers))
  const held = await holdWrite(url, table, when(arranged))
  const killed = maintain(url)
  await held.reached()
  await killed.exit("SIGKILL")
  await held.lose()
  expect(await waiting(app)).toBe(1)

  const { code, output } = await maintain(url).exit()
  expect([code, output]).toEqual([0, expect.stringContaining('"guidanceWaiting":0')])
  await expectMaintained(arranged, "The limit was raised")
  expect(requests() - before).toBe(calls)
})

test("a process that decided too late submits the first decision, also if the process that wrote it died before the outcome", async () => {
  const arranged = await arrange()
  const { url, app, older } = arranged
  const other = await arranged.start()
  const [first, second, gone] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  // The words of the reason differ, so the two changes do.
  vendor.reply(
    raising("The limit was raised", () => (first.resolve(), second.promise)),
    raising("The notice names another limit", () => (second.resolve(), gone.promise)),
    losing,
  )
  const held = await holdWrite(url, "trace_events", endOf(older.belief_id))
  const killed = maintain(url)
  await first.promise
  const late = other.investigations.maintenance.pass()
  await held.reached()
  await killed.exit("SIGKILL")
  await held.lose()
  gone.resolve()
  await late

  await app.investigations.maintenance.pass()
  await expectMaintained(arranged, "The limit was raised")
})
