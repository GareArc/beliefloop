import { expect, test } from "bun:test"
import type { z } from "zod"
import { loadInputs } from "../../evals/scenario"
import {
  ActorKind,
  AdmissionResult,
  AdmissionStatus,
  type BeliefDraft,
  type BeliefRef,
  BeliefRead,
  type CognitiveRead,
  CognitiveWorkUnit,
  Commit,
  CommitFeedEntry,
  type Confidence,
  type ExecutionContext,
  type Investigator,
  Judgment,
  type LifecycleManager,
  type ModelGateway,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedIngestion,
  type PreparedSource,
  type Provider,
  ReadStatus,
  RecordedJudgment,
  Review,
  type ReviewDesk,
  SearchResult,
  SeedStatus,
  TraceEvent,
  TraceEventName,
  type TraceReader,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution, traceReads } from "../doubles/execution"
import { RecordingReviewDesk, ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel } from "../doubles/model"
import { authorization, draft } from "./examples"

// SIMULATED. A person wrote these drafts and this judgment to exercise the contracts. They are not cognitive results.
const drafted = (source_id: string, locator: string, subject: string, claim: string): BeliefDraft =>
  draft({
    subject,
    claim,
    aspect: "Default visibility of a publication",
    scope: `The code captured as ${source_id}. Other entry points are unknown.`,
    basis: { source_refs: [{ source_id, locator }], premise_refs: [], reason: "The fallback value in the code" },
  })
const SIMULATED_DRAFTS: Record<string, BeliefDraft> = {
  "S-01": drafted("S-01", "L5", "Community publishing", "Publications are public by default"),
  "S-02": drafted("S-02", "L5", "Enterprise publishing", "Publications are restricted by default"),
}
const simulatedJudgment = (premise_refs: BeliefRef[]) => ({
  mutations: [
    {
      type: MutationType.Create,
      draft: draft({
        subject: "Community and Enterprise publishing",
        aspect: "Default visibility of a publication",
        claim: "The editions choose different defaults, and the reason is not recorded",
        scope: "The two captured entry points",
        kind: "inferred",
        state: "open",
        confidence: "low",
        basis: { source_refs: [], premise_refs, reason: "One default is public and the other is restricted" },
      }),
    },
  ],
  reviews: [
    {
      target: { mutationIndex: 0 },
      question: "Should the two editions publish with different defaults?",
      reason: "The difference decides who can see new content",
      delivery: "notify",
    },
  ],
})

// The consumers below see ports only. Any implementation of those ports can replace the doubles.
const provider: Provider<PreparedSource> = {
  async prepare(capture): Promise<PreparedIngestion> {
    const drafted = SIMULATED_DRAFTS[capture.source.id]
    return { sources: [capture], drafts: drafted ? [drafted] : [] }
  },
}

async function admit(lifecycle: LifecycleManager, capture: PreparedSource, context: ExecutionContext) {
  const { sources, drafts } = await provider.prepare(capture, context)
  const result = await lifecycle.commit(
    {
      operation_id: context.taskId,
      actor: context.authorization.actor,
      root_id: context.rootId,
      cause_id: context.causeId,
      sources,
      mutations: drafts.map(draft => ({ type: MutationType.Create, draft })),
    },
    context.authorization,
  )
  if (result.status !== MutationStatus.Committed) throw new Error(result.status)
  return result.commit
}

function createInvestigator(ports: {
  reads: CognitiveRead
  model: ModelGateway
  lifecycle: LifecycleManager
  trace: Pick<TraceReader, "findJudgment">
  desk: ReviewDesk
}): Investigator {
  return {
    async investigate(unit, context) {
      const earlier = await ports.trace.findJudgment(context.taskId, context.authorization)
      if (earlier.status === ReadStatus.Forbidden) {
        throw new OperationError(OperationErrorCode.Forbidden, "The earlier judgment is restricted")
      }
      const { trace, recorded } = earlier.status === ReadStatus.Ok ? earlier.value : await decide(unit, context)
      const { mutations, reviews } = recorded.judgment
      const batch = {
        operation_id: context.taskId,
        actor: context.authorization.actor,
        root_id: context.rootId,
        cause_id: context.causeId,
        mutations,
      }
      const written = mutations.length ? await ports.lifecycle.commit(batch, context.authorization) : null
      if (written?.status === MutationStatus.Conflict) {
        throw new OperationError(OperationErrorCode.Conflict, "A target moved")
      }
      if (written && written.status !== MutationStatus.Committed) throw new Error(written.status)
      const publication = { judgment: trace, record: recorded.judgment, commit: written?.commit ?? null }
      if (reviews.length) await ports.desk.publish(publication, context.authorization)
      return recorded.seeds
    },
  }

  async function decide(unit: CognitiveWorkUnit, context: ExecutionContext) {
    const reads = traceReads(ports.reads, context.trace)
    const bound = { ...context, minWatermark: unit.minWatermark }
    const found = await reads.search({ text: "default visibility publication" }, bound)
    if (found.result.status === ReadStatus.Behind) {
      throw new OperationError(OperationErrorCode.Behind, "The index has not caught up")
    }
    if (found.result.status !== ReadStatus.Ok) throw new Error(found.result.status)
    roundTrip(SearchResult, found.result.value)
    const generated = await ports.model.generate(
      {
        instructions: "Simulated",
        messages: [{ role: "user", content: JSON.stringify(found.result.value.hits) }],
        tools: [],
        output: Judgment,
        maxOutputTokens: 1000,
      },
      context,
    )
    if (generated.type !== "output") throw new Error("Expected a judgment")
    const recorded: RecordedJudgment = {
      unit,
      judgment: {
        operationId: context.taskId,
        ...generated.output,
        outputs: generated.output.mutations.map((_, mutationIndex) => ({
          mutationIndex,
          reads: [found.trace],
          reason: "Both defaults came from this search",
        })),
      },
      seeds: unit.seeds.map(seed => ({
        seed,
        status: SeedStatus.Covered,
        mutationIndexes: [0],
        reviewIndexes: [0],
        reason: "The defaults differ",
      })),
      unknowns: ["Whether the difference is intended"],
    }
    const links = [found.trace, generated.trace]
    const trace = await context.trace.record({ name: TraceEventName.JudgmentRecorded, data: recorded, links })
    return { trace, recorded }
  }
}

function roundTrip<T>(schema: z.ZodType<T>, value: T): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value)
}

async function arrange() {
  const core = new SimulatedCore()
  const trace = new SimulatedTrace()
  const reads = new SimulatedRead(core)
  const desk = new RecordingReviewDesk(core)
  const { captures, reply } = await loadInputs("publishing-defaults")
  const premises: BeliefRef[] = []
  for (const id of ["S-01", "S-02"]) {
    const capture = captures.find(({ source }) => source.id === id)!
    const context = simulatedExecution({ taskId: `admit-${id}`, authorization: authorization(ActorKind.Provider), trace })
    const commit = await admit(core, capture, context)
    roundTrip(Commit, commit)
    premises.push(commit.changes[0]!.after)
  }
  const unit = { seeds: [premises[1]!], minWatermark: 2 }
  const attempt = (number: number, budget = {}) =>
    simulatedExecution({
      taskId: "investigate-1",
      causes: ["admit-S-02"],
      authorization: authorization(ActorKind.Investigator),
      trace,
      attempt: number,
      budget,
    })
  return { core, trace, reads, desk, premises, unit, attempt, reply }
}

test("a synthetic source, draft, commit, read, judgment, review and reply pass through every boundary", async () => {
  const { core, trace, reads, desk, premises, unit, attempt, reply } = await arrange()
  const usage = { inputTokens: 80, cachedInputTokens: null, outputTokens: 20, reasoningTokens: null, totalTokens: 100 }
  const model = new ScriptedModel([{ output: simulatedJudgment(premises), usage }])
  const context = attempt(1)
  roundTrip(CognitiveWorkUnit, unit)
  const seeds = await createInvestigator({ reads, model, lifecycle: core, trace, desk }).investigate(unit, context)

  expect(seeds).toMatchObject([{ seed: premises[1], status: SeedStatus.Covered }])
  expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - usage.totalTokens, modelCalls: 6 })
  const committed = await core.findCommit("investigate-1", context.authorization)
  if (committed.status !== ReadStatus.Ok) throw new Error(committed.status)
  const inference = committed.value.changes[0]!.after
  const [published] = await desk.findByOperation("investigate-1", context.authorization)
  if (published?.status !== ReadStatus.Ok) throw new Error("No Review was published")
  const review = published.value
  expect(review).toMatchObject({ target: inference, state: "open", delivery: "notify" })
  roundTrip(Review, review)

  const signal = {
    submissionId: "reply-1",
    author: { kind: ActorKind.Human, id: "ana" },
    content: reply,
    reviewId: review.id,
    target: review.target,
  }
  const intake = new ScriptedIntake(core, (_, source) =>
    ["Community", "Enterprise"].map(edition =>
      draft({
        subject: `${edition} publishing`,
        claim: `Simulated assertion about the ${edition} default`,
        kind: "asserted",
        basis: { source_refs: [source], premise_refs: [], reason: "Stated in the reply" },
      }),
    ),
  )
  const narrowed = authorization(ActorKind.Provider, { accessLabels: review.accessLabels })
  const answering = simulatedExecution({ taskId: "reply-1", authorization: narrowed, trace })
  const admission = await intake.submit(signal, answering)
  roundTrip(AdmissionResult, admission)
  expect(admission).toMatchObject({ status: AdmissionStatus.Admitted, commit: { watermark: 4 } })

  const observed = await reads.get(premises[0]!, { ...context, minWatermark: 0 })
  if (observed.status !== ReadStatus.Ok) throw new Error(observed.status)
  roundTrip(BeliefRead, observed.value)
  expect(observed.value).toMatchObject({ belief: SIMULATED_DRAFTS["S-01"], head: premises[0] })
  for (const entry of await core.read({ workspaceId: "demo", after: 0, limit: 10 })) roundTrip(CommitFeedEntry, entry)
  for (const event of trace.events) roundTrip(TraceEvent, event)
})

test("a restart after the commit publishes the recorded judgment without another model call", async () => {
  const { core, trace, reads, desk, premises, unit, attempt } = await arrange()
  const model = new ScriptedModel([{ output: simulatedJudgment(premises) }])
  const interrupted: ReviewDesk = {
    get: desk.get.bind(desk),
    findByOperation: desk.findByOperation.bind(desk),
    publish: () => Promise.reject(new Error("process stopped")),
  }
  const first = createInvestigator({ reads, model, lifecycle: core, trace, desk: interrupted })
  await expect(first.investigate(unit, attempt(1))).rejects.toThrow("process stopped")

  const noModel = new ScriptedModel([])
  const second = createInvestigator({ reads, model: noModel, lifecycle: core, trace, desk })
  const spent = { maxTokens: 0, maxModelCalls: 0 }
  for (const number of [2, 3]) await second.investigate(unit, attempt(number, spent))

  expect((await core.snapshot("demo")).watermark).toBe(3)
  expect(await desk.findByOperation("investigate-1", attempt(4).authorization)).toMatchObject([
    { status: ReadStatus.Ok, value: { judgment: { runId: "simulated-run-investigate-1-1" } } },
  ])
})

test("a restart without the labels of the first attempt stops instead of deciding again", async () => {
  const { core, trace, reads, desk, premises, unit, attempt } = await arrange()
  const model = new ScriptedModel([{ output: simulatedJudgment(premises) }])
  await createInvestigator({ reads, model, lifecycle: core, trace, desk }).investigate(unit, attempt(1))

  const investigator = createInvestigator({ reads, model: new ScriptedModel([]), lifecycle: core, trace, desk })
  const narrower = authorization(ActorKind.Investigator, { accessLabels: ["other-team"] })
  const restart = simulatedExecution({ taskId: "investigate-1", authorization: narrower, trace, attempt: 2 })
  await expect(investigator.investigate(unit, restart)).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  expect((await core.snapshot("demo")).watermark).toBe(3)
})

test("a lagging index defers the work instead of hiding the change", async () => {
  const { core, trace, reads, desk, unit, attempt } = await arrange()
  reads.holdAt(1)
  const investigator = createInvestigator({ reads, model: new ScriptedModel([]), lifecycle: core, trace, desk })
  await expect(investigator.investigate(unit, attempt(1))).rejects.toMatchObject({ code: OperationErrorCode.Behind })
  expect((await core.snapshot("demo")).watermark).toBe(2)
})

test("a moved target reports a conflict and publishes nothing", async () => {
  const { core, trace, reads, desk, premises, unit, attempt } = await arrange()
  const target = premises[0]!
  const revise = (confidence: Confidence) => ({
    type: MutationType.Revise,
    target,
    draft: { ...SIMULATED_DRAFTS["S-01"]!, confidence },
  })
  const dream = authorization(ActorKind.Dream)
  const edit = { operation_id: "dream-1", actor: dream.actor, root_id: "dream-1", cause_id: "dream-1" }
  expect((await core.commit({ ...edit, mutations: [revise("medium")] }, dream)).status).toBe("committed")

  const stale = { mutations: [revise("low")], reviews: simulatedJudgment([]).reviews }
  const investigator = createInvestigator({ reads, model: new ScriptedModel([{ output: stale }]), lifecycle: core, trace, desk })
  await expect(investigator.investigate(unit, attempt(1))).rejects.toMatchObject({ code: OperationErrorCode.Conflict })
  expect((await core.snapshot("demo")).watermark).toBe(3)
  expect(await desk.findByOperation("investigate-1", attempt(1).authorization)).toEqual([])
})

test.each([
  ["an out-of-range review target", { output: { mutations: [], reviews: simulatedJudgment([]).reviews } }, {}, OperationErrorCode.MalformedOutput],
  ["a refusal", { error: OperationErrorCode.Refused }, {}, OperationErrorCode.Refused],
  ["an exhausted allowance", { output: { mutations: [], reviews: [] } }, { maxTokens: 999 }, OperationErrorCode.BudgetExhausted],
])("%s writes nothing", async (_, step, budget, code) => {
  const { core, trace, reads, desk, unit, attempt } = await arrange()
  const investigator = createInvestigator({ reads, model: new ScriptedModel([step]), lifecycle: core, trace, desk })
  await expect(investigator.investigate(unit, attempt(1, budget))).rejects.toMatchObject({ code })
  expect((await core.snapshot("demo")).watermark).toBe(2)
  expect(await trace.findJudgment("investigate-1", authorization(ActorKind.Investigator))).toEqual({
    status: ReadStatus.NotFound,
  })
})
