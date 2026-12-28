import { expect, test } from "bun:test"
import type { z } from "zod"
import { loadInputs } from "../../evals/scenario"
import {
  ActorKind,
  AdmissionResult,
  AdmissionStatus,
  Belief,
  type BeliefRef,
  CognitiveWorkUnit,
  Commit,
  CommitFeedEntry,
  HumanSignal,
  type Id,
  Judgment,
  type JudgmentOutput,
  JudgmentRecord,
  type LifecycleManager,
  OperationErrorCode,
  outputsOf,
  OutputType,
  ProjectionStatus,
  PublicationStatus,
  ReadStatus,
  type Resolution,
  resolutionSignal,
  SeedStatus,
  Ticket,
  TraceEvent,
} from "@beliefloop/contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { RecordingTickets, simulatedReviewer } from "../doubles/tickets"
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
  const tickets = new RecordingTickets(core)
  const { captures, replies } = await loadInputs("publishing-defaults")
  const premises: BeliefRef[] = []
  for (const id of ["S-01", "S-02"]) {
    const capture = captures.find(({ source }) => source.id === id)!
    const context = simulatedExecution({ taskId: `admit-${id}`, ...as(ActorKind.Provider), trace })
    const commit = await admit(core, capture, context)
    roundTrip(Commit, commit!)
    premises.push(commit!.changes[0]!.belief)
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
  const ports = (model: ScriptedModel) => ({ reads, monitor: reads, model, lifecycle: core, trace })
  // What Runtime does with the first question of the operation: one final review, and the publication if it is approved.
  async function publish() {
    const [recorded, committed] = await Promise.all([trace.findJudgment("investigate-1"), core.findCommit("investigate-1")])
    if (recorded.status !== ReadStatus.Ok || committed.status !== ReadStatus.Ok) throw new Error("Nothing was decided")
    const { record } = recorded.value
    const [question] = outputsOf(record, OutputType.Review)
    const candidate = { operationId: record.operationId, output: question!.position }
    const context = simulatedExecution({ taskId: "review-1", causes: ["investigate-1"], ...as(ActorKind.Skeptic), trace })
    const approval = await simulatedReviewer(reads).review({ candidate, recorded: recorded.value, commit: committed.value }, context)
    const published = await tickets.publish({ record, proposer: committed.value.actor, commit: committed.value, approval })
    if (published.status !== PublicationStatus.Published) throw new Error(published.status)
    return published.ticket
  }
  return { core, trace, reads, publish, premises, seed, unit, attempt, ports, reply: replies["both-editions"]! }
}

test("a synthetic source, draft, commit, read, judgment, Ticket and resolution pass through every boundary", async () => {
  const { core, trace, publish, premises, seed, unit, attempt, ports, reply } = await arrange()
  const usage = { inputTokens: 80, cachedInputTokens: null, outputTokens: 20, reasoningTokens: null, totalTokens: 100 }
  const model = new ScriptedModel([{ output: judging(seed, [inferring(premises), asking(0)]), usage }])
  const context = attempt(1)
  roundTrip(CognitiveWorkUnit, unit)
  const record = await dispatch(ports(model), unit, context)

  roundTrip(JudgmentRecord, record)
  expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - usage.totalTokens, modelCalls: 6 })
  const committed = await core.findCommit("investigate-1")
  if (committed.status !== ReadStatus.Ok) throw new Error(committed.status)
  const ticket = await publish()
  expect(ticket).toMatchObject({ target: committed.value.changes[0]!.belief, delivery: "notify" })
  roundTrip(Ticket, ticket)

  const resolver = { kind: ActorKind.Human, id: "ana" }
  const resolution: Resolution = { ticketId: ticket.id, resolver, conclusion: reply, discussion: [], resolvedAt: ticket.publishedAt }
  const signal = resolutionSignal(ticket, resolution)
  roundTrip(HumanSignal, signal)
  const answering = { taskId: "reply-1", causes: ["investigate-1"], ...as(ActorKind.Provider), trace }
  const admission = await new ScriptedIntake(core, simulatedAssertions).submit(signal, simulatedExecution(answering))
  roundTrip(AdmissionResult, admission)
  expect(admission).toMatchObject({ status: AdmissionStatus.Admitted, commit: { watermark: 4 } })

  const observed = await core.get(premises[0]!)
  if (observed.status !== ReadStatus.Ok) throw new Error(observed.status)
  roundTrip(Belief, observed.value)
  expect(observed.value).toMatchObject({ ...SIMULATED_DRAFTS["S-01"], state: "active" })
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

test("a restart after the commit continues with the recorded judgment, without another model call or commit", async () => {
  const { core, publish, trace, premises, seed, unit, attempt, ports } = await arrange()
  const usage = { inputTokens: 9000, cachedInputTokens: null, outputTokens: 900, reasoningTokens: null, totalTokens: 9900 }
  const model = new ScriptedModel([{ output: judging(seed, [inferring(premises), asking(0)]), usage }])
  const interrupted: LifecycleManager = {
    findCommit: id => core.findCommit(id),
    async commit(...input) {
      await core.commit(...input)
      throw new Error("process stopped")
    },
  }
  const first = attempt(1, { maxTokens: 9000 })
  await expect(createInvestigator({ ...ports(model), lifecycle: interrupted }).investigate(unit, first)).rejects.toThrow(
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
  const committed = await core.findCommit("investigate-1")
  if (committed.status !== ReadStatus.Ok) throw new Error(committed.status)
  expect(await publish()).toMatchObject({ target: committed.value.changes[0]!.belief })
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
  const { core, trace, reads, seed, unit, attempt, ports } = await arrange()
  reads.unavailable = true
  const { results } = await dispatch(ports(new ScriptedModel([])), unit, attempt(1))
  expect(results).toEqual([{ seed, status: SeedStatus.Unresolved, reason: "No index could answer", outputs: [] }])
  expect(JSON.stringify(trace.events)).toContain(ProjectionStatus.NotReady)
  expect((await core.snapshot()).watermark).toBe(2)
})

test("two seeds share a run but keep their own results, and an omitted one is accounted for", async () => {
  const { core, publish, premises, seed, attempt, ports } = await arrange()
  const unit = { seeds: premises, minWatermark: 2 }
  const model = new ScriptedModel([{ output: judging(seed, [inferring(premises), asking(0)]) }])
  const { results } = await dispatch(ports(model), unit, attempt(1))
  expect(results).toMatchObject([
    { seed, status: SeedStatus.Covered, outputs: [{ type: "inferred" }, { type: "review" }] },
    { seed: premises[0], status: SeedStatus.Unresolved, outputs: [] },
  ])
  expect((await core.snapshot()).watermark).toBe(3)
  expect(await publish()).toMatchObject({ candidate: { operationId: "investigate-1", output: { resultIndex: 0, outputIndex: 1 } } })
})

const FABRICATED = { belief_id: "B-404" }
test.each<[string, (seed: BeliefRef) => ScriptedStep, object, OperationErrorCode]>([
  ["a question about a missing output", seed => ({ output: judging(seed, [asking(0)]) }), {}, "malformed_output"],
  ["evidence that no read returned", seed => ({ output: judging(seed, [inferring([FABRICATED])]) }), {}, "invalid_input"],
  ["an answer for a seed nobody asked about", () => ({ output: judging(FABRICATED, []) }), {}, "invalid_input"],
  ["a refusal", () => ({ error: OperationErrorCode.Refused }), {}, "refused"],
  ["an allowance without tokens", seed => ({ output: judging(seed, []) }), { maxTokens: 0 }, "budget_exhausted"],
  ["an allowance without calls", seed => ({ output: judging(seed, []) }), { maxModelCalls: 0 }, "budget_exhausted"],
])("%s writes nothing", async (_, step, budget, code) => {
  const { core, trace, seed, unit, attempt, ports } = await arrange()
  const running = dispatch(ports(new ScriptedModel([step(seed)])), unit, attempt(1, budget))
  await expect(running).rejects.toMatchObject({ code })
  expect((await core.snapshot()).watermark).toBe(2)
  for (const found of [await trace.findJudgment("investigate-1"), await core.findCommit("investigate-1")]) {
    expect(found).toEqual({ status: ReadStatus.NotFound })
  }
})
