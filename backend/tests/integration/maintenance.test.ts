// The whole path of a guidance update over PostgreSQL: Sources, Providers, Lifecycle, M3, Dream, Trace and the CLI are
// real. The model vendor is a local server that plays back SIMULATED answers and the encoder hashes words.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type BeliefRef, type ModelMessage, MutationStatus, MutationType, ReadStatus, refOf } from "@beliefloop/contracts"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { maintenanceIn } from "../../src/modules/dream"
import { findMissingLinks } from "../../src/modules/trace"
import { as, draft } from "../contract/examples"
import { extracted } from "../ingestion-harness"
import { keyOf } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import { encoderA } from "./memory-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const OLD = "Uploads may be 100 MB at most"
const NEW = "Uploads may be 200 MB at most"
const DREAM = as(ActorKind.Dream)

const vendor = fakeVendor()
type Reply = Parameters<typeof vendor.reply>[0]
const replying = (write: (messages: ModelMessage[]) => object | Promise<object>): Reply => async request => {
  const { messages } = (await request.json()) as { messages: ModelMessage[] }
  const output = await write(messages.filter(({ role }) => role === "user"))
  return completion({ content: JSON.stringify(output) }, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })(request)
}
const stating = (claim: string) => replying(() => ({ beliefs: [extracted({ claim, subject: "Uploads", aspect: "Size", scope: "All uploads", evidence: [{ lines: "L1", quote: claim }] })] }))
const nothing = replying(() => ({ rationale: "Nothing replaced it" }))
const raising = (reason = "The limit was raised", meanwhile: () => Promise<unknown> = async () => {}) =>
  replying(async messages => {
    await meanwhile()
    return { rationale: reason, retire: [{ record: keyOf(messages, OLD), by: "S1", because: "new_version", scope: "same", reason }] }
  })

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
})

async function createSpace() {
  const database = await createEmptyDatabase()
  ends.push(() => database.drop())
  const start = async (): Promise<Application> => {
    const app = await compose(
      { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
      // No sample, so that a test sees every call that guidance costs.
      { log: () => {}, settings: { ...DEFAULT_SETTINGS, maintenance: { ...DEFAULT_SETTINGS.maintenance, sample: 0 } }, modelDefaults: simulatedModels(vendor.url), encoder: encoderA() },
    )
    ends.push(() => app.close())
    return app
  }
  return { url: database.url, start }
}

// A rule from the first version of a document, an inference from it, and a second version that waits for Dream.
async function updateGuidance(app: Application): Promise<{ older: BeliefRef; newer: BeliefRef; inference: BeliefRef }> {
  const { sources, core } = app
  vendor.reply(stating(OLD))
  await sources.addDocument({ name: "uploads.md", content: OLD })
  expect(await sources.drain()).toMatchObject({ admitted: 1 })
  const older = refOf((await sources.cognitionOf({ document: "uploads.md", version: 1 }))!.beliefs[0]!)
  const mutation = { type: MutationType.Create, draft: draft({ claim: "Imports pass by the upload limit", kind: "inferred", basis: { source_refs: [], premise_refs: [older], reason: "Simulated" } }) }
  const inferred = await core.commit({ operation_id: "infer", ...as(ActorKind.Investigator), causes: [], mutations: [mutation] }, as(ActorKind.Investigator))
  if (inferred.status !== MutationStatus.Committed) throw new Error(inferred.status)
  vendor.reply(stating(NEW))
  await sources.addVersion({ name: "uploads.md", content: NEW })
  expect(await sources.drain()).toMatchObject({ admitted: 1 })
  const newer = refOf((await sources.cognitionOf({ document: "uploads.md", version: 2 }))!.beliefs[0]!)
  await app.memory.sync.catchUp()
  return { older, newer, inference: inferred.commit.changes[0]!.belief }
}
const hitsOf = async ({ memory }: Application, include_retired = false) =>
  (await memory.read.search({ text: "Uploads may be MB at most", include_retired }, { outsideRun: true })).hits.map(({ belief_id }) => belief_id)
const maintainedVersions = async ({ sources }: Application) =>
  (await sources.documents())[0]!.versions.map(({ version, maintainedAt }) => [version, maintainedAt !== null])

test("a guidance update retires the replaced rule and what rested on it, and the history stays readable after a restart", async () => {
  const space = await createSpace()
  const app = await space.start()
  const { older, newer, inference } = await updateGuidance(app)

  // An ordinary document asks for nothing.
  expect(await app.investigations.maintenance.pass()).toEqual([])
  await app.sources.setGuidance("uploads.md", true)
  const lost = replying(() => ({ rationale: "Gone", retire: [{ record: "S1", because: "lost_premise", reason: "The limit that it names is gone" }] }))
  const before = vendor.received.length
  // The first version is offered too, and its rule is the one that is checked first.
  vendor.reply(nothing, raising(), lost)
  const made = await app.investigations.maintenance.pass()
  expect(made.map(({ target, trigger, outcome }) => [target, trigger, outcome?.result])).toEqual([
    [older, "guidance", "unchanged"],
    [newer, "guidance", "retired"],
    [inference, "dependent", "retired"],
  ])
  expect(vendor.received.length - before).toBe(3)
  expect(await maintainedVersions(app)).toEqual([[2, true], [1, true]])

  const store = createPostgresTraceStore(app.database)
  const [run] = await store.runsOf(made[1]!.taskId)
  expect(maintenanceIn((await store.findRun(run!))!.events)).toMatchObject({ target: newer, guidance: { document: "uploads.md", version: 2 }, outcome: made[1]!.outcome! })
  const trace = await app.investigations.reader.resolve({ belief: older })
  expect(findMissingLinks(trace)).toEqual([])
  expect(trace.unavailable).toEqual([])

  await app.close()
  const restarted = await space.start()
  await restarted.memory.sync.catchUp()
  expect(await restarted.investigations.maintenance.pass()).toEqual([])
  expect(vendor.received.length - before).toBe(3)
  expect(await hitsOf(restarted)).toEqual([newer.belief_id])
  expect(await hitsOf(restarted, true)).toContain(older.belief_id)
  const old = await restarted.core.get(older)
  expect(old).toMatchObject({ status: ReadStatus.Ok, value: { claim: OLD, scope: "All uploads", state: "retired", retirement: { reason: "The limit was raised", replaced_by: newer } } })
})

test("a competing retirement wins, and Dream writes nothing over it", async () => {
  const app = await (await createSpace()).start()
  const { older } = await updateGuidance(app)
  await app.sources.setGuidance("uploads.md", true)
  const mutation = { type: MutationType.Retire, target: older, reason: "Somebody else was faster" }
  vendor.reply(nothing, raising("Late", () => app.core.commit({ operation_id: "first", ...DREAM, causes: [], mutations: [mutation] }, DREAM)))
  const made = await app.investigations.maintenance.pass()
  expect(made.map(({ outcome }) => outcome?.result)).toEqual(["unchanged", "skipped"])
  const read = await app.core.get(older)
  const retirement = read.status === ReadStatus.Ok ? read.value.retirement : undefined
  expect(retirement).toMatchObject({ reason: "Somebody else was faster" })
  expect(retirement).not.toHaveProperty("replaced_by")
  // Dream asked for one check and wrote no commit of its own.
  expect((await app.core.read({ after: 0, limit: 100 })).filter(({ commit }) => commit.actor.kind === ActorKind.Dream).map(({ commit }) => commit.operation_id)).toEqual(["first"])
  expect(await maintainedVersions(app)).toEqual([[2, true], [1, true]])
})

test("two processes that check the same guidance write one change", async () => {
  const space = await createSpace()
  const one = await space.start()
  const { older } = await updateGuidance(one)
  await one.sources.setGuidance("uploads.md", true)
  // The first version alone, so that both then meet at the second one.
  const { maintenance } = one.investigations
  await one.sources.acknowledge({ document: "uploads.md", version: 1 })
  const two = await space.start()
  const both = Promise.withResolvers<void>()
  let asked = 0
  const together = () => (++asked === 2 && both.resolve(), both.promise)
  const kept = replying(() => ({ rationale: "It still holds" }))
  vendor.reply(raising("First", together), raising("Second", together), kept, kept)
  await Promise.all([maintenance.pass(), two.investigations.maintenance.pass()])
  await maintenance.pass()
  expect(await maintainedVersions(one)).toEqual([[2, true], [1, true]])
  const commits = (await one.core.read({ after: 0, limit: 100 })).filter(({ commit }) => commit.actor.kind === ActorKind.Dream)
  expect(commits.map(({ commit }) => commit.changes)).toEqual([[{ type: MutationType.Retire, belief: older }]])
})

test("the command makes one pass and says what it did", async () => {
  const { url } = await createSpace()
  const { code, output } = await spawnApp({ DATABASE_URL: url }, ["src/main.ts", "maintain"]).exit()
  expect(code).toBe(0)
  expect(output).toContain('"event":"maintenance_ended","checks":0,"guidanceWaiting":0')
})
