import { expect, test } from "bun:test"
import type { z } from "zod"
import { loadInputs } from "../../evals/scenario"
import {
  ActorKind,
  AdmissionResult,
  AdmissionStatus,
  type BeliefRef,
  BeliefRead,
  CognitiveWorkUnit,
  Commit,
  CommitFeedEntry,
  type Id,
  Judgment,
  type JudgmentOutput,
  JudgmentRecord,
  OperationErrorCode,
  ProjectionStatus,
  ReadStatus,
  Review,
  type ReviewDesk,
  SeedStatus,
  TraceEvent,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { RecordingReviewDesk, ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { admit, createInvestigator, dispatch, SIMULATED_DRAFTS, simulatedAssertions } from "./consumers"
import { as, draft } from "./examples"

// SIMULATED. A person wrote this judgment to exercise the contracts. It is not a cognitive result.
const inferring = (premise_refs: BeliefRef[]): JudgmentOutput => ({
  type: "inferred",
  draft: draft({
    subject: "Community and Enterprise publishing",
    claim: "The editions choose different defaults, and the reason is not recorded",
    scope: "The two captured entry points",
    kind: "inferred",
    state: "active",
    confidence: "low",
    basis: { source_refs: [], premise_refs, reason: "One default is public and the other is restricted" },
  }),
  reads: [],
})
const asking = (outputIndex: number): JudgmentOutput => ({
  type: "review",
  classification: "difference",
  intent: {
    target: { outputIndex },
    question: "Should the two editions publish with different defaults?",
    reason: "The difference decides who can see new content",
    delivery: "notify",
  },
  reads: [],
})
const judging = (seed: BeliefRef, outputs: JudgmentOutput[]): Judgment => ({
  results: [{ seed, status: SeedStatus.Covered, outputs }],
})

function roundTrip<T>(schema: z.ZodType<T>, value: T): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value)
}

async function arrange() {
  const core = new SimulatedCore()
  const trace = new SimulatedTrace()
  const reads = new SimulatedRead(core)
  const desk = new RecordingReviewDesk()
  const { captures, replies } = await loadInputs("publishing-defaults")
  const premises: BeliefRef[] = []
  for (const id of ["S-01", "S-02"]) {
    const capture = captures.find(({ source }) => source.id === id)!
    const context = simulatedExecution({ taskId: `admit-${id}`, ...as(ActorKind.Provider), trace })
    const commit = await admit(core, capture, context)
    roundTrip(Commit, commit!)
    premises.push(commit!.changes[0]!.after)
  }
  const seed = premises[1]!
  const unit = { seeds: [seed], minWatermark: 2 }
  const attempt = (number: number, budget = {}) =>
    simulatedExecution({
      taskId: "investigate-1",
      causes: ["admit-S-02"],
      ...as(ActorKind.Investigator),
      trace,
      attempt: number,
      budget,
    })
  const ports = (model: ScriptedModel) => ({ reads, monitor: reads, model, lifecycle: core, trace, desk })
  return { core, trace, reads, desk, premises, seed, unit, attempt, ports, reply: replies["both-editions"]! }
}

test("a synthetic source, draft, commit, read, judgment, review and reply pass through every boundary", async () => {
  const { core, trace, desk, premises, seed, unit, attempt, ports, reply } = await arrange()
  const usage = { inputTokens: 80, cachedInputTokens: null, outputTokens: 20, reasoningTokens: null, totalTokens: 100 }
  const model = new ScriptedModel([{ output: judging(seed, [inferring(premises), asking(0)]), usage }])
  const context = attempt(1)
  roundTrip(CognitiveWorkUnit, unit)
  const record = await dispatch(ports(model), unit, context)

  roundTrip(JudgmentRecord, record)
  expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - usage.totalTokens, modelCalls: 6 })
  const committed = await core.findCommit("investigate-1")
  if (committed.status !== ReadStatus.Ok) throw new Error(committed.status)
  const published = await desk.findByOperation("investigate-1")
  if (published.status !== ReadStatus.Ok) throw new Error(published.status)
  const review = published.value[0]!
  expect(review).toMatchObject({ target: committed.value.changes[0]!.after, state: "open", delivery: "notify" })
  roundTrip(Review, review)

  const signal = {
    submissionId: "reply-1",
    author: { kind: ActorKind.Human, id: "ana" },
    turns: [
      { speaker: { kind: ActorKind.Investigator, id: "investigator" }, text: review.question },
      { speaker: { kind: ActorKind.Human, id: "ana" }, text: reply },
    ],
    reviewId: review.id,
    target: review.target,
  }
  const answering = { taskId: "reply-1", causes: ["investigate-1"], ...as(ActorKind.Provider), trace }
  const admission = await new ScriptedIntake(core, simulatedAssertions).submit(signal, simulatedExecution(answering))
  roundTrip(AdmissionResult, admission)
  expect(admission).toMatchObject({ status: AdmissionStatus.Admitted, commit: { watermark: 4 } })

  const observed = await core.get(premises[0]!)
  if (observed.status !== ReadStatus.Ok) throw new Error(observed.status)
  roundTrip(BeliefRead, observed.value)
  expect(observed.value).toMatchObject({ belief: SIMULATED_DRAFTS["S-01"], head: premises[0] })
  for (const entry of await core.read({ after: 0, limit: 10 })) roundTrip(CommitFeedEntry, entry)
  for (const event of trace.events) roundTrip(TraceEvent, event)

  // The root is found by following causes. No record stores it.
  const chain: Id[] = ["reply-1"]
  for (const id of chain) {
    const found = await core.findCommit(id)
    if (found.status === ReadStatus.Ok) chain.push(...found.value.causes)
  }
  expect(chain).toEqual(["reply-1", "investigate-1", "admit-S-02"])
})

test("a restart after the commit publishes the recorded judgment without another model call", async () => {
  const { core, desk, trace, premises, seed, unit, attempt, ports } = await arrange()
  const usage = { inputTokens: 9000, cachedInputTokens: null, outputTokens: 900, reasoningTokens: null, totalTokens: 9900 }
  const model = new ScriptedModel([{ output: judging(seed, [inferring(premises), asking(0)]), usage }])
  const interrupted: Pick<ReviewDesk, "publish"> = { publish: () => Promise.reject(new Error("process stopped")) }
  const first = attempt(1, { maxTokens: 9000 })
  await expect(createInvestigator({ ...ports(model), desk: interrupted }).investigate(unit, first)).rejects.toThrow(
    "process stopped",
  )

  // The last call passed the soft limit, so nothing is left for the next attempts.
  const left = first.allowance.remaining()
  expect(left.tokens).toBe(0)
  for (const number of [2, 3]) {
    const next = attempt(number, { maxTokens: left.tokens, maxModelCalls: left.modelCalls })
    await createInvestigator(ports(new ScriptedModel([]))).investigate(unit, next)
  }

  expect((await core.snapshot()).watermark).toBe(3)
  const recorded = await trace.findJudgment("investigate-1")
  if (recorded.status !== ReadStatus.Ok) throw new Error(recorded.status)
  expect(recorded.value.trace.runId).toBe(first.runId)
  expect(await desk.findByOperation("investigate-1")).toMatchObject({ value: [{ judgment: recorded.value.trace }] })
})

const waits = (trace: SimulatedTrace) => trace.events.filter(({ data }) => Bun.deepMatch({ operation: "projection.wait" }, data))

test("a lagging index is waited for once, and then used as it is", async () => {
  const { core, trace, reads, premises, seed, unit, attempt, ports } = await arrange()
  reads.holdAt(1)
  const model = new ScriptedModel([{ output: judging(seed, []) }])
  await dispatch(ports(model), unit, attempt(1), 5)

  expect(waits(trace)).toHaveLength(1)
  const progress = { projection: "simulated-term-overlap", checkpoint: 1, status: ProjectionStatus.Ready }
  const ended = trace.events.filter(({ name }) => name === "call.ended").map(({ data }) => data)
  expect(ended).toContainEqual(expect.objectContaining({ output: [progress] }))
  expect(ended).toContainEqual(
    expect.objectContaining({ output: { hits: [premises[0]], contributions: [expect.objectContaining(progress)] } }),
  )
  expect(await trace.findJudgment("investigate-1")).toMatchObject({
    status: ReadStatus.Ok,
    value: { record: { results: [{ seed, status: SeedStatus.Covered }] } },
  })
  expect((await core.snapshot()).watermark).toBe(2)
})

test("the wait ends as soon as the index has caught up", async () => {
  const { reads } = await arrange()
  reads.holdAt(1)
  setTimeout(() => reads.holdAt(null), 5)
  expect(await reads.waitFor(2, 60_000)).toMatchObject([{ checkpoint: 2 }])
})

test("an index that cannot answer leaves the seed unresolved instead of without a finding", async () => {
  const { core, trace, reads, desk, seed, unit, attempt, ports } = await arrange()
  reads.unavailable = true
  const { results } = await dispatch(ports(new ScriptedModel([])), unit, attempt(1))
  expect(results).toEqual([{ seed, status: SeedStatus.Unresolved, reason: "No index could answer", outputs: [] }])
  expect(JSON.stringify(trace.events)).toContain(ProjectionStatus.NotReady)
  expect((await core.snapshot()).watermark).toBe(2)
  expect(await desk.findByOperation("investigate-1")).toEqual({ status: ReadStatus.Ok, value: [] })
})

test("two seeds share a run but keep their own results, and an omitted one is accounted for", async () => {
  const { core, desk, premises, seed, attempt, ports } = await arrange()
  const unit = { seeds: premises, minWatermark: 2 }
  const model = new ScriptedModel([{ output: judging(seed, [inferring(premises), asking(0)]) }])
  const { results } = await dispatch(ports(model), unit, attempt(1))
  expect(results).toMatchObject([
    { seed, status: SeedStatus.Covered, outputs: [{ type: "inferred" }, { type: "review" }] },
    { seed: premises[0], status: SeedStatus.Unresolved, outputs: [] },
  ])
  expect((await core.snapshot()).watermark).toBe(3)
  expect(await desk.findByOperation("investigate-1")).toMatchObject({ value: [{ output: { resultIndex: 0, outputIndex: 1 } }] })
})

const FABRICATED = { belief_id: "B-404", revision: 1 }
test.each<[string, (seed: BeliefRef) => ScriptedStep, object, OperationErrorCode]>([
  ["a question about a missing output", seed => ({ output: judging(seed, [asking(0)]) }), {}, "malformed_output"],
  ["evidence that no read returned", seed => ({ output: judging(seed, [inferring([FABRICATED])]) }), {}, "invalid_input"],
  ["an answer for a seed nobody asked about", () => ({ output: judging(FABRICATED, []) }), {}, "invalid_input"],
  ["a refusal", () => ({ error: OperationErrorCode.Refused }), {}, "refused"],
  ["an allowance without tokens", seed => ({ output: judging(seed, []) }), { maxTokens: 0 }, "budget_exhausted"],
  ["an allowance without calls", seed => ({ output: judging(seed, []) }), { maxModelCalls: 0 }, "budget_exhausted"],
])("%s writes nothing", async (_, step, budget, code) => {
  const { core, trace, desk, seed, unit, attempt, ports } = await arrange()
  const running = dispatch(ports(new ScriptedModel([step(seed)])), unit, attempt(1, budget))
  await expect(running).rejects.toMatchObject({ code })
  expect((await core.snapshot()).watermark).toBe(2)
  for (const found of [await trace.findJudgment("investigate-1"), await desk.findByOperation("investigate-1")]) {
    expect(found).toEqual({ status: ReadStatus.NotFound })
  }
})
