// The application composes itself here: the real Investigator, M3, Runtime, gateway, Lifecycle, Trace and PostgreSQL.
// The model vendor is a local server that plays back SIMULATED answers, the encoder hashes words and the Review Desk is
// the recording double of M6. So these tests show wiring, evidence bindings and recovery, not cognition.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  beliefKey,
  type BeliefRef,
  type EmbeddingModel,
  evidenceOf,
  type Investigator,
  type ModelMessage,
  OperationError,
  OperationErrorCode,
  type OutputPosition,
  ReadStatus,
  type ReviewDesk,
  type ReviewPublication,
} from "../../contracts"
import { type Application, compose, type CognitiveServices, DEFAULT_SETTINGS, type Platform, type Settings } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createInvestigator, OUTCOME } from "../../src/modules/investigation"
import { ControlledClock } from "../clock"
import { RecordingReviewDesk } from "../doubles/interaction"
import { admitLines, ask, callsIn, inference, keyOf, seedAnswer } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import { ControlledEncoder, encoderA } from "./memory-support"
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
  const fast = { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 10, projectionSyncMs: 20, limits: { ...DEFAULT_SETTINGS.limits, ...limits } }
  const database = await createEmptyDatabase()
  const desk = new RecordingReviewDesk()
  const logged: { event: string; fields: Record<string, unknown> }[] = []
  const app: Application = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      log: (event, fields = {}) => void logged.push({ event, fields }),
      clock,
      settings: clock ? DEFAULT_SETTINGS : fast,
      modelConfig: simulatedModels(vendor.url),
      encoder,
      bindServices: platform => ({ desk, ...bind(platform) }),
    },
  )
  ends.push(async () => {
    await app.close()
    await database.drop()
  })
  const traces = createPostgresTraceStore(app.database)
  return {
    app,
    desk,
    logged,
    investigate: app.investigations!.investigate,
    drain: () => app.investigations!.runtime.drain(),
    // The calls of each run of one task, in order.
    async runsOf(taskId: string) {
      const runs = await Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId)))
      return runs.map(run => callsIn(run!.events))
    },
    async judgmentOf(taskId: string) {
      const found = await traces.findJudgment(taskId)
      return found?.data as any
    },
    async reviewsOf(operationId: string) {
      const found = await desk.findByOperation(operationId)
      return found.status === ReadStatus.Ok ? found.value : []
    },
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

const heads = async (app: Application) => (await app.core.snapshot()).heads.filter(({ kind }) => kind === "inferred")

test("one unit gives a silent inference, a board question and a notification, each bound to its own evidence", async () => {
  const { app, investigate, reviewsOf, judgmentOf, runsOf } = await start()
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

  const inferred = await heads(app)
  expect(inferred.every(({ state }) => state === "active")).toBe(true)
  expect(inferred.map(({ claim, basis }) => [claim, basis.premise_refs])).toEqual([
    ["Nightly exports outlive the rule", [seeds[0], rule]],
    ["Two jobs delete exports at different ages", [seeds[0], seeds[2]]],
    ["Report mails break the limit", [seeds[1], limit]],
  ])
  const reviews = await reviewsOf("manual-1")
  expect(reviews.map(({ delivery, target, output }) => [delivery, beliefKey(target), output])).toEqual([
    ["board", `${inferred[0]!.id}@1`, { resultIndex: 0, outputIndex: 1 }],
    ["notify", `${inferred[2]!.id}@1`, { resultIndex: 1, outputIndex: 1 }],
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

test("two questions about existing Beliefs are published without a commit", async () => {
  const { app, investigate, reviewsOf } = await start()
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
  expect((await reviewsOf("manual-2")).map(({ target }) => target)).toEqual([seeds[0], rule])
  expect((await app.core.snapshot()).watermark).toBe(before)
})

const finding = judged(messages => [
  seedAnswer("S1", { comparison: "different", inferences: [inference(["S1", keyOf(messages, RULE)], { ask: ask() })] }),
])

test("an attempt that ends after its judgment was recorded is finished without another inference", async () => {
  let dies = true
  const { app, investigate, reviewsOf, runsOf } = await start({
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
  expect(await heads(app)).toEqual([])
  dies = false
  const asked = vendor.received.length
  await investigate("manual-3", [seeds[0]])
  await investigate("manual-3", [seeds[0]])
  expect(vendor.received.length).toBe(asked)
  expect(await heads(app)).toHaveLength(1)
  expect(await reviewsOf("manual-3")).toHaveLength(1)
  const runs = await runsOf("manual-3")
  expect(runs.map(calls => calls.some(({ operation }) => operation === OUTCOME)).filter(Boolean)).toHaveLength(1)
})

test.each([
  ["before the desk had it", false],
  ["after the desk had it, so that only its answer was lost", true],
])("a publication that fails %s is repeated exactly: the same questions once, and nothing committed twice", async (_, arrived) => {
  const publications: ReviewPublication[] = []
  const inner = new RecordingReviewDesk()
  const desk: ReviewDesk = {
    get: id => inner.get(id),
    findByOperation: id => inner.findByOperation(id),
    async publish(publication) {
      publications.push(publication)
      const isFirst = publications.length === 1
      const reviews = isFirst && !arrived ? [] : await inner.publish(publication)
      if (isFirst) throw new OperationError(OperationErrorCode.Unavailable, "Simulated outage of the desk")
      return reviews
    },
  }
  const { app, drain } = await start({ bind: () => ({ desk }) })
  await admitLines(app.core, "handbook", [{ claim: RULE, kind: "asserted" }])
  await app.memory.sync.catchUp()
  // Two Seeds wait now: the rule and the job.
  await admitLines(app.core, "change", [{ claim: "Nightly job keeps export files for 60 days" }])
  vendor.reply(planned, judged(() => [
    seedAnswer("S1"),
    seedAnswer("S2", { comparison: "different", inferences: [inference(["S2", "S1"], { ask: ask() })] }),
  ]))
  const asked = vendor.received.length
  expect(await drain()).toMatchObject({ completed: 1, failed: 0, pending: 0 })
  expect(publications).toHaveLength(2)
  // Same operation, judgment and commit, which is all that a desk needs to recognize the retry.
  expect(publications[1]).toEqual(publications[0]!)
  expect(vendor.received.length - asked).toBe(2)
  expect(await heads(app)).toHaveLength(1)
  const { commit } = (await app.core.read({ after: 0, limit: 10 })).at(-1)!
  const reviews = await inner.findByOperation(commit.operation_id)
  expect(reviews).toMatchObject({ status: "ok", value: [{ target: commit.changes[0]!.after }] })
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
  const [dispatched] = await runsOf("investigate-3-1")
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
  expect(await heads(app)).toHaveLength(1)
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
