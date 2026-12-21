import {
  type BeliefDraft,
  type BeliefRef,
  type CognitiveRead,
  type CognitiveWorkUnit,
  type Commit,
  createsOf,
  type ExecutionContext,
  findSeedGaps,
  type HumanSignal,
  type Investigator,
  Judgment,
  type JudgmentRecord,
  type LifecycleManager,
  type ModelGateway,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedIngestion,
  type PreparedSource,
  type ProjectionMonitor,
  ProjectionStatus,
  type Provider,
  ReadStatus,
  type ReviewDesk,
  type SeedResult,
  SeedStatus,
  type SourceRef,
  type TraceReader,
  type TraceRef,
} from "../../contracts"
import { tracedCall, traceReads } from "../doubles/execution"
import { draft } from "./examples"

// SIMULATED. A person wrote these drafts to exercise the contracts. They are not cognitive results.
const ASPECT = "Default visibility of a publication"
const observed = (source_id: string, locator: string, subject: string, claim: string): BeliefDraft =>
  draft({
    subject,
    claim,
    aspect: ASPECT,
    scope: `The code captured as ${source_id}. Other entry points are unknown.`,
    basis: { source_refs: [{ source_id, locator }], premise_refs: [], reason: "The fallback value in the code" },
  })
export const SIMULATED_DRAFTS: Record<string, BeliefDraft> = {
  "S-01": observed("S-01", "L5", "Community publishing", "Publications are public by default"),
  "S-02": observed("S-02", "L5", "Enterprise publishing", "Publications are restricted by default"),
  "S-04": observed("S-04", "L11", "Enterprise bulk import publishing", "Publications are restricted by default"),
}

const EDITION_DEFAULT = /the (\w+) edition, regular publishing (?:is|must be) (\w+) by default/g
// Reads the final turn only, as the Human Provider does: earlier turns are context.
export const simulatedAssertions = ({ turns }: HumanSignal, source: SourceRef): BeliefDraft[] =>
  [...turns.at(-1)!.text.matchAll(EDITION_DEFAULT)].map(([, edition, visibility]) =>
    draft({
      subject: `${edition} publishing`,
      aspect: ASPECT,
      claim: `Regular publications are ${visibility} by default`,
      scope: `Regular publishing in the ${edition} edition`,
      kind: "asserted",
      basis: { source_refs: [source], premise_refs: [], reason: "Stated in the reply" },
    }),
  )

// Everything below sees ports only. Any implementation of those ports can replace the doubles.
const provider: Provider<PreparedSource> = {
  async prepare(capture): Promise<PreparedIngestion> {
    const drafted = SIMULATED_DRAFTS[capture.source.id]
    return { sources: [capture], drafts: drafted ? [drafted] : [] }
  },
}

// Null for a capture without drafts, which commits nothing.
export async function admit(
  lifecycle: LifecycleManager,
  capture: PreparedSource,
  context: ExecutionContext,
): Promise<Commit | null> {
  const { sources, drafts } = await provider.prepare(capture, context)
  if (drafts.length === 0) return null
  const { taskId: operation_id, actor, causes } = context
  const mutations = drafts.map(draft => ({ type: MutationType.Create, draft }))
  const result = await lifecycle.commit({ operation_id, actor, causes, sources, mutations }, context)
  if (result.status !== MutationStatus.Committed) throw new Error(result.status)
  return result.commit
}

export type InvestigatorPorts = {
  reads: CognitiveRead
  model: ModelGateway
  lifecycle: LifecycleManager
  trace: Pick<TraceReader, "findJudgment">
  desk: Pick<ReviewDesk, "publish">
}

export function createInvestigator(ports: InvestigatorPorts): Investigator {
  return {
    async investigate(unit, context) {
      const earlier = await ports.trace.findJudgment(context.taskId)
      const recorded = earlier.status === ReadStatus.Ok ? earlier.value : await decide(unit, context)
      const commit = await write(recorded.record, context)
      await ports.desk.publish({ judgment: recorded.trace, record: recorded.record, commit })
      return recorded.record
    },
  }

  async function write(record: JudgmentRecord, context: ExecutionContext): Promise<Commit | null> {
    const mutations = createsOf(record)
    if (mutations.length === 0) return null
    const { taskId: operation_id, actor, causes } = context
    const written = await ports.lifecycle.commit({ operation_id, actor, causes, mutations }, context)
    if (written.status === MutationStatus.Committed) return written.commit
    const { Unavailable, Forbidden, InvalidInput } = OperationErrorCode
    const code = [Unavailable, Forbidden].find(code => code === written.status) ?? InvalidInput
    throw new OperationError(code, `The write was ${written.status}`)
  }

  async function decide(unit: CognitiveWorkUnit, context: ExecutionContext) {
    const evidence = await Promise.all(unit.seeds.map(seed => gather(seed, context)))
    const usable = evidence.filter(({ answered }) => answered)
    const judged = usable.length > 0 ? await judge(usable.flatMap(({ beliefs }) => beliefs), context) : []
    const gaps = findSeedGaps(usable.map(({ seed }) => seed), judged.map(({ seed }) => seed))
    const unresolved = (seed: BeliefRef, reason: string): SeedResult => ({
      seed,
      status: SeedStatus.Unresolved,
      reason,
      outputs: [],
    })
    const results = [
      ...judged.map(result => bind(result, evidence)),
      ...gaps.missing.map(seed => unresolved(seed, "The model gave no answer for it")),
      ...evidence.filter(({ answered }) => !answered).map(({ seed }) => unresolved(seed, "No index could answer")),
    ]
    return context.trace.recordJudgment(unit, { results })
  }

  // Shared retrieval would save work here. Each seed keeps its own reads, so its outputs can only cite those.
  async function gather(seed: BeliefRef, context: ExecutionContext) {
    const reads = traceReads(ports.reads, context)
    const opened = await reads.get(seed)
    if (opened.result.status !== ReadStatus.Ok) throw new Error(opened.result.status)
    const { subject, aspect } = opened.result.value.belief
    const found = await reads.search({ text: `${subject} ${aspect}` })
    const candidates = await Promise.all(found.result.hits.map(hit => reads.get(hit)))
    return {
      seed,
      answered: found.result.contributions.some(({ status }) => status !== ProjectionStatus.NotReady),
      reads: [opened, found, ...candidates].map(({ trace }) => trace),
      beliefs: [opened, ...candidates].flatMap(({ result }) => (result.status === ReadStatus.Ok ? [result.value.belief] : [])),
    }
  }

  async function judge(beliefs: unknown[], context: ExecutionContext): Promise<SeedResult[]> {
    const messages = [{ role: "user" as const, content: JSON.stringify(beliefs) }]
    const request = { instructions: "Simulated", messages, tools: [], output: Judgment, maxOutputTokens: 1000 }
    const generated = await ports.model.generate(request, context)
    if (generated.type !== "output") throw new Error("Expected a judgment")
    return generated.output.results
  }

  // A model cannot know trace references, so the role adds them to whatever rests on evidence.
  function bind(result: SeedResult, evidence: { seed: BeliefRef; reads: TraceRef[] }[]): SeedResult {
    const reads = evidence.find(({ seed }) => Bun.deepEquals(seed, result.seed))?.reads ?? []
    if (result.status === SeedStatus.Unresolved) return result
    const outputs = result.outputs.map(output => ({ ...output, reads }))
    return { ...result, outputs, ...(result.basis && { reads }) }
  }
}

// What Runtime does around one investigation: wait once for the index, record the progress, and start either way.
export async function dispatch(
  ports: InvestigatorPorts & { monitor: ProjectionMonitor },
  unit: CognitiveWorkUnit,
  context: ExecutionContext,
  waitMs = 0,
): Promise<JudgmentRecord> {
  const { minWatermark } = unit
  await tracedCall(context.trace, "projection.wait", { minWatermark, waitMs }, () =>
    ports.monitor.waitFor(minWatermark, waitMs, context.signal),
  )
  return createInvestigator(ports).investigate(unit, context)
}
