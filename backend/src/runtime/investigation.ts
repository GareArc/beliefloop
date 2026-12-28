import {
  ActorKind,
  beliefKey,
  type CognitiveWorkUnit,
  type ExecutionContext,
  findSeedGaps,
  type Id,
  type Investigator,
  OperationError,
  OperationErrorCode,
  type ProjectionMonitor,
  ReadStatus,
  type RecordedJudgment,
  type TraceReader,
  type TraceRecorder,
} from "@beliefloop/contracts"
import { tracedCall } from "../modules/trace"
import { type Adjustable, present } from "../shared/adjustable"
import { type AttemptOptions, type AttemptPorts, exhausted, forRole, resume, stillDecided } from "./attempt"
import type { InvestigatingRole } from "./batches"
import type { InvestigationTask } from "./dispatch-store"
import type { FinishJudgment } from "./finish-judgment"

export type InvestigationLimits = {
  tokensForOneSeed: number
  tokensForManySeeds: number
  modelCalls: number
  timeoutMs: number
  projectionWaitMs: number
}

export type InvestigationLimitsByRole = Readonly<Record<InvestigatingRole, InvestigationLimits>>

export type InvestigationPorts = AttemptPorts & {
  // An Investigator ends when its judgment is recorded. It never commits or publishes: Runtime alone completes the
  // recorded judgment through `finishJudgment`, in this attempt or in a later one, so a missing commit or candidate is
  // made up for without inferring again. An attempt without a recorded judgment fails.
  investigator: Investigator
  // The discovery of the Skeptic, which has the same shape. Null if none is bound: its tasks then fail visibly.
  skeptic: Investigator | null
  finishJudgment: FinishJudgment
  monitor: ProjectionMonitor
  reader: Pick<TraceReader, "findJudgment">
  limits: Adjustable<InvestigationLimitsByRole>
}

// `claim` is null for a task that Runtime does not manage.
export type OwnedTask = InvestigationTask & { claim: Id | null }

// Makes one attempt at a task and resolves once its decision is committed and its questions are private candidates.
// Runtime and the CLI share it, and it is the only path that completes a judgment.
export function createInvestigation(ports: InvestigationPorts) {
  async function findDecision({ taskId }: ExecutionContext): Promise<RecordedJudgment | null> {
    const found = await ports.reader.findJudgment(taskId)
    return found.status === ReadStatus.Ok ? found.value : null
  }

  async function decide(investigator: Investigator, waitMs: number, unit: CognitiveWorkUnit, context: ExecutionContext): Promise<RecordedJudgment> {
    const { minWatermark } = unit
    await tracedCall(context.trace, "projection.wait", { minWatermark, waitMs }, () =>
      ports.monitor.waitFor(minWatermark, waitMs, context.signal),
    )
    // A role that only listens for the abort would not notice one that came before it began.
    context.signal.throwIfAborted()
    const own = forRole(context)
    await investigator.investigate(structuredClone(unit), { ...own, trace: judgingFor(unit, context.trace) })
    const decision = await findDecision(context)
    if (decision) return decision
    throw new OperationError(OperationErrorCode.MalformedOutput, `The ${context.actor.kind} ended without recording a decision`)
  }

  async function perform({ role, unit }: OwnedTask, { projectionWaitMs }: InvestigationLimits, context: ExecutionContext, { closing }: AttemptOptions) {
    const investigator = role === ActorKind.Skeptic ? ports.skeptic : ports.investigator
    const earlier = await findDecision(context)
    if (!earlier && closing) throw exhausted(closing.lastFailure)
    if (!earlier && !investigator) throw invalid(`No ${role} is bound that could investigate`)
    const decision = earlier ?? (await decide(investigator!, projectionWaitMs, unit, context))
    checkSeeds(unit, decision.record.results.map(({ seed }) => seed))
    await ports.finishJudgment(decision, context).catch(error => {
      throw closing && error instanceof OperationError ? stillDecided(error) : error
    })
  }

  return async (task: OwnedTask, options: AttemptOptions = {}): Promise<void> => {
    // Nothing that the caller or the role does to its unit later changes what the decision must answer.
    const assigned = structuredClone(task)
    const { taskId, role, unit, causes, claim } = assigned
    const limits = (await present(ports.limits))[role]
    const maxTokens = unit.seeds.length === 1 ? limits.tokensForOneSeed : limits.tokensForManySeeds
    const budget = { maxTokens, maxModelCalls: limits.modelCalls, timeoutMs: limits.timeoutMs }
    const invocation = await resume(ports, { taskId, causes, actor: { kind: role, id: role } }, budget)
    const runner = ports.runnerFor({ taskId, claim })
    await runner.run(invocation, context => perform(assigned, limits, context, options), options.stop)
  }
}
export type Investigation = ReturnType<typeof createInvestigation>

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

// The task ID can come from a person, who may name other seeds than the first time.
function checkSeeds(unit: CognitiveWorkUnit, answered: CognitiveWorkUnit["seeds"]): void {
  const { missing, unexpected } = findSeedGaps(unit.seeds, answered)
  const different = [...missing, ...unexpected].map(beliefKey)
  if (different.length > 0) throw invalid(`The recorded decision is about other seeds: ${different.join(", ")}`)
}

// A role could hand in its judgment with another unit than the one it got. The judgment is checked against `assigned`.
const judgingFor = (assigned: CognitiveWorkUnit, trace: TraceRecorder): TraceRecorder => ({
  record: event => trace.record(event),
  recordJudgment: (_, judgment) => trace.recordJudgment(assigned, judgment),
})
