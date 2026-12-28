// The real Skeptic over M3, the gateway, the Runner, Lifecycle, Trace and PostgreSQL. The model vendor is a local server
// that plays back SIMULATED answers and the encoder hashes words, so these tests show wiring, evidence bindings and what
// the recorder accepts, not cognition.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  type BeliefRef,
  type CandidateReview,
  createsOf,
  type ExecutionContext,
  type ModelMessage,
  OperationErrorCode,
  outputsOf,
  OutputType,
  type RecordedJudgment,
  ticketContent,
  TraceEventName,
} from "@beliefloop/contracts"
import { compose, DEFAULT_SETTINGS } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createCandidateReviewer, createSkeptic, REVIEW } from "../../src/modules/investigation"
import { createTraceRecorder } from "../../src/modules/trace"
import { createRunner } from "../../src/runtime/runner"
import { as } from "../contract/examples"
import { admitLines, ask, callsIn, keyOf, seedAnswer } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const RULE = "Export files are deleted after 30 days"
const JOB = "Nightly job keeps export files for 60 days"
const FIX = "Nightly job keeps export files for 20 days now"

const vendor = fakeVendor()
type Reply = Parameters<typeof vendor.reply>[0]
const replying = (write: (messages: ModelMessage[]) => object): Reply => async request => {
  const { messages } = (await request.json()) as { messages: ModelMessage[] }
  const shown = messages.filter(({ role }) => role === "user" || role === "tool")
  return completion({ content: JSON.stringify(write(shown)) }, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })(request)
}
const planned = replying(() => ({ seeds: [] }))

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
})

async function start() {
  const database = await createEmptyDatabase()
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    { log: () => {}, settings: DEFAULT_SETTINGS, modelDefaults: simulatedModels(vendor.url), encoder: encoderA() },
  )
  ends.push(async () => {
    await app.close()
    await database.drop()
  })
  const store = createPostgresTraceStore(app.database)
  const now = () => new Date()
  const runner = createRunner({ clock: app.clock, log: () => {}, graceMs: 1_000, recorderOf: run => createTraceRecorder({ store, now }, run) })
  const run = <T>(kind: ActorKind, taskId: string, work: (context: ExecutionContext) => Promise<T>) =>
    runner.run({ taskId, causes: [], ...as(kind), budget: { maxTokens: 60_000, maxModelCalls: 8, timeoutMs: 30_000 } }, work)
  const ports = { read: app.memory.read, gateway: app.models.generation(ActorKind.Skeptic) }
  const eventsOf = async (taskId: string) => (await Promise.all((await store.runsOf(taskId)).map(id => store.findRun(id)))).flatMap(found => found?.events ?? [])

  const [rule] = (await admitLines(app.core, "handbook", [{ claim: RULE, kind: "asserted" }])) as [BeliefRef]
  const [job] = (await admitLines(app.core, "export-job", [{ claim: JOB }])) as [BeliefRef]
  await app.memory.sync.catchUp()

  // The Skeptic asks about the job, and the question is the candidate.
  vendor.reply(planned, replying(messages => ({ results: [seedAnswer("S1", { comparison: "different", questions: [{ about: "S1", ...ask(), evidence: [keyOf(messages, RULE)] }] })] })))
  const record = await run(ActorKind.Skeptic, "conflicts-1", context => createSkeptic(ports).investigate({ seeds: [job], minWatermark: 0 }, context))
  const judged = (await eventsOf("conflicts-1")).find(({ name }) => name === TraceEventName.JudgmentRecorded)!
  const recorded: RecordedJudgment = { trace: { runId: judged.runId, sequence: judged.sequence }, record }
  const [question] = outputsOf(record, OutputType.Review)
  const input: CandidateReview = { candidate: { operationId: "conflicts-1", output: question!.position }, recorded, commit: null }
  const review = (taskId: string, kind: ActorKind = ActorKind.Skeptic) => run(kind, taskId, context => createCandidateReviewer(ports).review(input, context))
  return { app, rule, job, record, input, review, eventsOf }
}

const stands = replying(messages => ({
  verdict: "stands",
  rationale: "The job departs from the rule",
  evidence: ["S1"],
  link: { kind: "departs_from_rule", records: ["S1", keyOf(messages, RULE)] },
}))

test("a conflict becomes a candidate that a review of its own approves, and the recorder accepts both", async () => {
  const { rule, job, record, input, review, eventsOf } = await start()
  expect(createsOf(record)).toEqual([])
  vendor.reply(planned, stands)
  const approval = await review("review-1")
  expect(approval.disposition).toMatchObject({ decision: "approve", basis: { premise_refs: [job, rule] } })
  const events = await eventsOf("review-1")
  expect(events[approval.trace.sequence]).toMatchObject({ name: TraceEventName.DispositionRecorded, data: approval.disposition })
  expect(callsIn(events).find(({ operation }) => operation === REVIEW)).toMatchObject({ input: { judgment: input.recorded.trace, reviewer: { kind: "skeptic" } } })
  const content = ticketContent({ record, proposer: as(ActorKind.Skeptic).actor, commit: null, approval })
  expect(content).toMatchObject({ target: job, delivery: "board", classification: "difference" })
})

test("a fix that arrives after the judgment suppresses it, while both premises are Active", async () => {
  const { app, job, review } = await start()
  const [fix] = (await admitLines(app.core, "later", [{ claim: FIX }])) as [BeliefRef]
  await app.memory.sync.catchUp()
  vendor.reply(planned, replying(messages => ({ verdict: "outdated", rationale: "The job keeps files for 20 days now", evidence: ["S1", keyOf(messages, FIX)] })))
  expect((await review("review-1")).disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [job, fix] } })
})

test("while Memory is down a review asks no model and calls for a recheck", async () => {
  const { app, review, eventsOf } = await start()
  await app.memoryStorage.close()
  const before = vendor.received.length
  expect((await review("review-1")).disposition).toMatchObject({ decision: "recheck" })
  expect(vendor.received.length).toBe(before)
  expect((await eventsOf("review-1")).filter(({ name }) => name === TraceEventName.DispositionRecorded)).toHaveLength(1)
})

test("a vendor outage rejects without a disposition, and a run of an Investigator cannot review", async () => {
  const { review, eventsOf } = await start()
  vendor.reply(...Array.from({ length: 8 }, () => () => new Response("down", { status: 503 })))
  await expect(review("review-1")).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  await expect(review("review-2", ActorKind.Investigator)).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  const events = [...(await eventsOf("review-1")), ...(await eventsOf("review-2"))]
  expect(events.some(({ name }) => name === TraceEventName.DispositionRecorded)).toBe(false)
})
