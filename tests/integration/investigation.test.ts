// The application composes itself here: the real Investigator, M3, Runtime, gateway, Lifecycle, Trace and PostgreSQL.
// The model vendor is a local server that plays back SIMULATED answers, the encoder hashes words, and the reviewer and
// the Tickets are doubles that nothing here reaches. So these tests show wiring, evidence bindings and recovery, not cognition.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { eq } from "drizzle-orm"
import {
  type BeliefRef,
  type EmbeddingModel,
  evidenceOf,
  type Investigator,
  type ModelMessage,
  OperationError,
  OperationErrorCode,
  type OutputPosition,
} from "../../contracts"
import { type Application, compose, type CognitiveServices, DEFAULT_SETTINGS, type Platform, type Settings } from "../../src/composition"
import { candidates } from "../../src/infrastructure/postgres/schema/scheduling"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createInvestigator, OUTCOME } from "../../src/modules/investigation"
import { ControlledClock } from "../clock"
import { RecordingTickets, simulatedReviewer } from "../doubles/tickets"
import { admitLines, ask, callsIn, inference, keyOf, seedAnswer } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import { ControlledEncoder, encoderA } from "./memory-support"
import { failStaging, OUTSIDE_ONLY } from "./dispatch-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const vendor = fakeVendor()
const USAGE = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
type Reply = Parameters<typeof vendor.reply>[0]

// The vendor's answer to one request, written by a function of the messages that the Investigator sent.
const replying = (write: (messages: ModelMessage[]) => object): Reply => async request => {
  const { messages } = (await request.json()) as { messages: ModelMessage[] }
  const shown = messages.filter(({ role }) => role === "user" || role === "tool")
  return completion({ content: JSON.stringify(write(shown)) }, "stop", USAGE)(request)
}
const planned = replying(() => ({ seeds: [] }))
const judged = (write: (messages: ModelMessage[]) => object[]) => replying(messages => ({ results: write(messages) }))

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
})

type Options = {
  encoder?: EmbeddingModel
  limits?: Partial<Settings["limits"]>
  bind?: (platform: Platform) => Partial<CognitiveServices>
  // With a clock that the test moves, the application runs with its default settings.
  clock?: ControlledClock
}

async function start({ encoder = encoderA(), limits = {}, bind = () => ({}), clock }: Options = {}) {
  // Only what is admitted is investigated, so one drain is one investigation.
  const fast = { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 10, projectionSyncMs: 20, allowance: OUTSIDE_ONLY, limits: { ...DEFAULT_SETTINGS.limits, ...limits } }
  const database = await createEmptyDatabase()
  const tickets = new RecordingTickets()
  const logged: { event: string; fields: Record<string, unknown> }[] = []
  const app: Application = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      log: (event, fields = {}) => void logged.push({ event, fields }),
      clock,
      settings: clock ? DEFAULT_SETTINGS : fast,
      modelConfig: simulatedModels(vendor.url),
      encoder,
      bindServices: platform => ({ reviewer: simulatedReviewer(platform.memory.read), publisher: tickets, tickets, ...bind(platform) }),
    },
  )
  ends.push(async () => {
    await app.close()
    await database.drop()
  })
  const traces = createPostgresTraceStore(app.database)
  return {
    app,
    logged,
    investigate: app.investigations.investigate,
    drain: () => app.investigations.runtime.drain(),
    // The calls of each run of one task, in order.
    async runsOf(taskId: string) {
      const runs = await Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId)))
      return runs.map(run => callsIn(run!.events))
    },
    async judgmentOf(taskId: string) {
      const found = await traces.findJudgment(taskId)
      return found?.data as any
    },
    // The questions as private candidates: the evidence of each, and then its target.
    candidatesOf: (operationId: string) =>
      app.database.db.select().from(candidates).where(eq(candidates.operationId, operationId)).orderBy(candidates.resultIndex, candidates.outputIndex),
  }
}

const RULE = "Export files are deleted after 30 days"
const LIMIT = "Report mails carry at most 10 attachments"

async function arrange(app: Application) {
  const [rule, limit] = (await admitLines(app.core, "handbook", [{ claim: RULE, kind: "asserted" }, { claim: LIMIT, kind: "asserted" }])) as [BeliefRef, BeliefRef]
  const seeds = await admitLines(app.core, "change", [
    { claim: "Nightly job keeps export files for 60 days" },
    { claim: "Report mails carry 40 attachments" },
    { claim: "Weekly job deletes export files after 30 days" },
  ])
  return { rule, limit, seeds: seeds as [BeliefRef, BeliefRef, BeliefRef] }
}

const inferredIn = async (app: Application) => (await app.core.snapshot()).beliefs.filter(({ kind }) => kind === "inferred")

test("one unit gives a silent inference, a board question and a notification as private candidates, each bound to its own evidence", async () => {
  const { app, investigate, candidatesOf, judgmentOf, runsOf } = await start()
  const { rule, limit, seeds } = await arrange(app)
  vendor.reply(
    planned,
    judged(messages => [
      seedAnswer("S1", {
        comparison: "different",
        inferences: [
          inference(["S1", keyOf(messages, RULE)], { claim: "Nightly exports outlive the rule", ask: ask() }),
          inference(["S1", keyOf(messages, "Weekly job")], { claim: "Two jobs delete exports at different ages" }),
        ],
      }),
      seedAnswer("S2", {
        comparison: "different",
        inferences: [inference(["S2", keyOf(messages, LIMIT)], { claim: "Report mails break the limit", ask: ask({ delivery: "notify", question: "Is the limit still 10?" }) })],
      }),
      seedAnswer("S3", { comparison: "consistent", rationale: "It follows the rule", evidence: [keyOf(messages, RULE)] }),
    ]),
  )
  await investigate("manual-1", seeds)

  const inferred = await inferredIn(app)
  expect(inferred.every(({ state }) => state === "active")).toBe(true)
  expect(inferred.map(({ claim, basis }) => [claim, basis.premise_refs])).toEqual([
    ["Nightly exports outlive the rule", [seeds[0], rule]],
    ["Two jobs delete exports at different ages", [seeds[0], seeds[2]]],
    ["Report mails break the limit", [seeds[1], limit]],
  ])
  const asked = await candidatesOf("manual-1")
  const deliveryOf = async ({ resultIndex, outputIndex }: (typeof asked)[number]) =>
    (await judgmentOf("manual-1")).results[resultIndex].outputs[outputIndex].intent.delivery
  expect(await Promise.all(asked.map(async row => [await deliveryOf(row), row.state, row.dependencies, row.resultIndex, row.outputIndex]))).toEqual([
    ["board", "waiting", [seeds[0], rule, { belief_id: inferred[0]!.id }], 0, 1],
    ["notify", "waiting", [seeds[1], limit, { belief_id: inferred[2]!.id }], 1, 1],
  ])
  // Each piece of evidence is one exact read of this run, and no output names the reads of another Seed.
  const judgment = await judgmentOf("manual-1")
  const readsOf = (position: OutputPosition) => evidenceOf(judgment, position).reads.map(({ sequence }) => sequence)
  const first = readsOf({ resultIndex: 0, outputIndex: 1 })
  const second = readsOf({ resultIndex: 1, outputIndex: 1 })
  expect(first.filter(read => second.includes(read))).toEqual([])
  expect(judgment.results[2]).toMatchObject({ status: "covered", outputs: [], basis: { premise_refs: [rule] } })
  const [calls] = await runsOf("manual-1")
  expect(calls!.find(({ operation }) => operation === OUTCOME)!.input).toMatchObject({ termination: "answered", rounds: 0 })
})

test("two questions about existing Beliefs become candidates without a commit", async () => {
  const { app, investigate, candidatesOf } = await start()
  const { rule, seeds } = await arrange(app)
  const before = (await app.core.snapshot()).watermark
  vendor.reply(
    planned,
    judged(messages => [
      seedAnswer("S1", {
        comparison: "different",
        questions: [
          { about: "S1", ...ask(), evidence: ["S1", keyOf(messages, RULE)] },
          { about: keyOf(messages, RULE), ...ask({ question: "Does it cover nightly jobs?" }), evidence: ["S1"] },
        ],
      }),
    ]),
  )
  await investigate("manual-2", [seeds[0]])
  expect((await candidatesOf("manual-2")).map(({ dependencies }) => dependencies)).toEqual([[seeds[0], rule], [rule, seeds[0]]])
  expect((await app.core.snapshot()).watermark).toBe(before)
})

const finding = judged(messages => [
  seedAnswer("S1", { comparison: "different", inferences: [inference(["S1", keyOf(messages, RULE)], { ask: ask() })] }),
])

test("an attempt that ends after its judgment was recorded is finished without another inference", async () => {
  let dies = true
  const { app, investigate, candidatesOf, runsOf } = await start({
    bind: ({ memory, models }) => {
      const real = createInvestigator({ read: memory.read, gateway: models.generation("investigator") })
      const investigator: Investigator = {
        async investigate(unit, context) {
          const record = await real.investigate(unit, context)
          if (dies) throw new OperationError(OperationErrorCode.Unavailable, "Simulated end of the attempt")
          return record
        },
      }
      return { investigator }
    },
  })
  const { seeds } = await arrange(app)
  vendor.reply(planned, finding)
  await expect(investigate("manual-3", [seeds[0]])).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(await inferredIn(app)).toEqual([])
  dies = false
  const asked = vendor.received.length
  await investigate("manual-3", [seeds[0]])
  await investigate("manual-3", [seeds[0]])
  expect(vendor.received.length).toBe(asked)
  expect(await inferredIn(app)).toHaveLength(1)
  expect(await candidatesOf("manual-3")).toHaveLength(1)
  const runs = await runsOf("manual-3")
  expect(runs.map(calls => calls.some(({ operation }) => operation === OUTCOME)).filter(Boolean)).toHaveLength(1)
})

test("candidates that could not be stored are stored by the next attempt: the same questions once, and nothing committed twice", async () => {
  const { app, drain, candidatesOf } = await start()
  await failStaging(app.database, 1)
  await admitLines(app.core, "handbook", [{ claim: RULE, kind: "asserted" }])
  await app.memory.sync.catchUp()
  // Two Seeds wait now: the rule and the job.
  await admitLines(app.core, "change", [{ claim: "Nightly job keeps export files for 60 days" }])
  vendor.reply(planned, judged(() => [
    seedAnswer("S1"),
    seedAnswer("S2", { comparison: "different", inferences: [inference(["S2", "S1"], { ask: ask() })] }),
  ]))
  const asked = vendor.received.length
  expect(await drain()).toMatchObject({ completed: 1, failed: 0, pending: 0, waitingCandidates: 1 })
  expect(vendor.received.length - asked).toBe(2)
  expect(await inferredIn(app)).toHaveLength(1)
  const { commit } = (await app.core.read({ after: 0, limit: 10 })).at(-1)!
  const [candidate, ...others] = await candidatesOf(commit.operation_id)
  expect(others).toEqual([])
  expect(candidate!.dependencies).toContainEqual(commit.changes[0]!.belief)
})

const nothing = judged(() => [seedAnswer("S1")])

test("investigate and drain synchronize the index before they wait for it", async () => {
  const { app, investigate, drain, runsOf } = await start()
  const { seeds } = await arrange(app)
  vendor.reply(planned, nothing)
  await investigate("manual-4", [seeds[0]])
  const [manual] = await runsOf("manual-4")
  const progress = (calls: typeof manual) => calls!.find(({ operation }) => operation === "projection.wait")!.output[0]
  expect(progress(manual)).toMatchObject({ checkpoint: 2, status: "ready" })
  expect(manual!.find(({ operation }) => operation === "read.search")!.output.hits.length).toBeGreaterThan(0)

  await admitLines(app.core, "later", [{ claim: "Monthly job keeps export files for 60 days" }])
  vendor.reply(planned, judged(() => Array.from({ length: 6 }, (_, index) => seedAnswer(`S${index + 1}`))))
  expect(await drain()).toMatchObject({ completed: 1, failed: 0 })
  const [dispatched] = await runsOf("investigate-1-1")
  expect(progress(dispatched)).toMatchObject({ checkpoint: 3, status: "ready" })
})

// Moves the time by one poll of the wait after another, until the run ends or `ms` have passed. Each poll is a real read
// of the index.
const POLL_MS = 25
async function passTime(clock: ControlledClock, run: Promise<void>, ms = Infinity) {
  const until = clock.now().getTime() + ms
  let isOver = false
  const end = run.catch(() => {}).then(() => void (isOver = true))
  while (!isOver && clock.now().getTime() < until) {
    await Promise.race([end, clock.untilWaitingFor(POLL_MS)])
    if (clock.isWaitingFor(POLL_MS)) clock.advance(POLL_MS)
  }
}
const waitOf = (calls: ReturnType<typeof callsIn>) => calls.find(({ operation }) => operation === "projection.wait")!

test("by default, an index that is ready only after more than five seconds is still used", async () => {
  const clock = new ControlledClock()
  const encoder = new ControlledEncoder(encoderA())
  const { app, investigate, runsOf, logged } = await start({ encoder, clock })
  const { seeds } = await arrange(app)
  encoder.hold()
  vendor.reply(planned, finding)
  const begun = clock.now().getTime()
  const run = investigate("manual-8", [seeds[0]])
  await passTime(clock, run, 6_000)
  encoder.open()
  // The time stands still until the sync that the wait started has built the index.
  while (!logged.some(({ event }) => event === "projection_synced")) await Bun.sleep(1)
  await passTime(clock, run)
  await run
  const [calls] = await runsOf("manual-8")
  expect(waitOf(calls!)).toMatchObject({ input: { waitMs: 15_000 }, output: [{ checkpoint: 2, status: "ready" }, {}] })
  expect(clock.now().getTime() - begun).toBeLessThan(15_000)
  // The question rests on the rule, which only the search could find.
  expect(await inferredIn(app)).toHaveLength(1)
})

test("by default, an index that stays behind is waited for once, tried a bounded number of times and reported as it is", async () => {
  const clock = new ControlledClock()
  const encoder = new ControlledEncoder(encoderA())
  let failures = 0
  const counting: EmbeddingModel = {
    space: encoder.space,
    embed: (texts, scope) => encoder.embed(texts, scope).catch(error => ((failures += 1), Promise.reject(error))),
  }
  const { app, investigate, judgmentOf, runsOf } = await start({ encoder: counting, clock })
  await arrange(app)
  await app.memory.sync.catchUp()
  encoder.failOn = /unreadable/
  const [seed] = (await admitLines(app.core, "late", [{ claim: "Monthly job keeps export files" }, { claim: "An unreadable line" }])) as [BeliefRef]
  vendor.reply(planned, nothing)
  const begun = clock.now().getTime()
  const run = investigate("manual-9", [seed])
  await passTime(clock, run)
  await run
  expect(clock.now().getTime() - begun).toBe(15_000)
  const [calls] = await runsOf("manual-9")
  expect(calls!.filter(({ operation }) => operation === "projection.wait")).toHaveLength(1)
  expect(waitOf(calls!)).toMatchObject({ input: { minWatermark: 3, waitMs: 15_000 }, output: [{ checkpoint: 2, status: "ready" }, {}] })
  const [seen] = calls!.find(({ operation }) => operation === OUTCOME)!.output.seeds
  expect(seen.limitations).toContain("The Belief Space has commits after 2 that this index does not cover yet.")
  expect(await judgmentOf("manual-9")).toMatchObject({ results: [{ seed, status: "covered", outputs: [] }] })
  // At most one try at the start and one per interval, and none after the wait.
  expect(failures).toBeGreaterThan(0)
  expect(failures).toBeLessThanOrEqual(1 + 15_000 / DEFAULT_SETTINGS.projectionSyncMs)
  const tried = failures
  clock.advance(60_000)
  await Bun.sleep(50)
  expect(failures).toBe(tried)
})

test("an index that cannot be synchronized is logged and leaves an honest result, not a failure", async () => {
  const encoder = new ControlledEncoder(encoderA())
  encoder.failOn = /./
  const { app, investigate, judgmentOf, logged } = await start({ encoder, limits: { projectionWaitMs: 100 } })
  const { seeds } = await arrange(app)
  vendor.reply(planned, nothing)
  await investigate("manual-5", [seeds[0]])
  expect(await judgmentOf("manual-5")).toMatchObject({ results: [{ status: "unresolved", reason: expect.stringContaining("No search could answer") }] })
  // The run did not wait for the sync, which can fail a little later.
  while (!logged.some(({ event }) => event === "projection_sync_failed")) await Bun.sleep(5)
  expect(logged).toContainEqual({ event: "projection_sync_failed", fields: { code: "unavailable" } })
})

test("a sync that fails at first is tried again while the run still waits", async () => {
  const encoder = new ControlledEncoder(encoderA())
  encoder.failOn = /./
  const { app, investigate, runsOf, logged } = await start({ encoder, limits: { projectionWaitMs: 20_000 } })
  const { seeds } = await arrange(app)
  vendor.reply(planned, nothing)
  const run = investigate("manual-7", [seeds[0]])
  while (!logged.some(({ event }) => event === "projection_sync_failed")) await Bun.sleep(5)
  encoder.failOn = null
  await run
  const [calls] = await runsOf("manual-7")
  expect(calls!.find(({ operation }) => operation === "projection.wait")!.output[0]).toMatchObject({ checkpoint: 2, status: "ready" })
})

test("a slow sync holds up neither the investigation nor the close, and nothing runs after it", async () => {
  const encoder = new ControlledEncoder(encoderA())
  const { app, investigate, runsOf } = await start({ encoder, limits: { projectionWaitMs: 100 } })
  const { seeds } = await arrange(app)
  encoder.hold()
  vendor.reply(planned, nothing)
  await investigate("manual-6", [seeds[0]])
  const [calls] = await runsOf("manual-6")
  expect(calls!.find(({ operation }) => operation === "projection.wait")!.output[0]).toMatchObject({ status: "not_ready" })
  const closing = app.close()
  encoder.open()
  await closing
  const embedded = encoder.texts.length
  await Bun.sleep(50)
  expect(encoder.texts.length).toBe(embedded)
})
