import {
  ActorKind,
  type ActorRef,
  beliefKey,
  type CognitiveWorkUnit,
  type ExecutionContext,
  findSeedGaps,
  type Id,
  type InvocationContext,
  type Investigator,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type ProjectionMonitor,
  ReadStatus,
  type RecordedJudgment,
  type TraceReader,
  type TraceRecorder,
} from "../../contracts"
import { tracedCall, type TraceStore } from "../modules/trace"
import { allowanceOf, historyOf, type IsCharged } from "./budget"
import type { InvestigationTask, TaskOwner } from "./dispatch-store"
import type { FinishJudgment } from "./finish-judgment"
import type { StoppableRunner } from "./runner"

const INVESTIGATOR: ActorRef = { kind: ActorKind.Investigator, id: "investigator" }

export type InvestigationLimits = {
  tokensForOneSeed: number
  tokensForManySeeds: number
  modelCalls: number
  timeoutMs: number
  projectionWaitMs: number
}

export type InvestigationPorts = {
  // Its runs can spend a model call and decide only while `owner` holds the task.
  runnerFor(owner: TaskOwner): StoppableRunner
  // The Investigator ends when its judgment is recorded. It never commits or publishes: Runtime alone completes the
  // recorded judgment through `finishJudgment`, in this attempt or in a later one, so a missing commit or publication
  // is made up for without inferring again. An attempt without a recorded judgment fails.
  investigator: Investigator
  finishJudgment: FinishJudgment
  monitor: ProjectionMonitor
  traces: Pick<TraceStore, "runsOf" | "findRun">
  reader: Pick<TraceReader, "findJudgment">
  isCharged: IsCharged
  limits: InvestigationLimits
}

// `claim` is null for a task that Runtime does not manage.
export type OwnedTask = InvestigationTask & { claim: Id | null }

export type AttemptOptions = {
  stop?: AbortSignal
  // The last attempt of a task that used up its attempts. It can finish a recorded judgment, but not infer one.
  closing?: { lastFailure: OperationFailure | null }
}

// Makes one attempt at a task and resolves once its decision is committed and published. Runtime and the CLI share it,
// and it is the only path that completes a judgment.
export function createInvestigation(ports: InvestigationPorts) {
  const { limits } = ports

  // A later attempt must repeat the commit of the first one exactly and can only spend what is left. So both come from
  // the original invocation in Trace, even if the configuration has changed since. Only the deadline is always new.
  async function resume({ taskId, unit, causes }: InvestigationTask): Promise<InvocationContext> {
    const maxTokens = unit.seeds.length === 1 ? limits.tokensForOneSeed : limits.tokensForManySeeds
    const budget = { maxTokens, maxModelCalls: limits.modelCalls }
    const { original, left } = allowanceOf(await historyOf(ports.traces, taskId), ports.isCharged) ?? {
      original: { causes, actor: INVESTIGATOR },
      left: budget,
    }
    if (original.actor.kind !== ActorKind.Investigator) throw invalid("This task belongs to another role")
    return { taskId, causes: original.causes, actor: original.actor, budget: { ...left, timeoutMs: limits.timeoutMs } }
  }

  async function findDecision({ taskId }: ExecutionContext): Promise<RecordedJudgment | null> {
    const found = await ports.reader.findJudgment(taskId)
    return found.status === ReadStatus.Ok ? found.value : null
  }

  async function decide(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<RecordedJudgment> {
    const { minWatermark } = unit
    const waitMs = limits.projectionWaitMs
    await tracedCall(context.trace, "projection.wait", { minWatermark, waitMs }, () =>
      ports.monitor.waitFor(minWatermark, waitMs, context.signal),
    )
    // An Investigator that only listens for the abort would not notice one that came before it began.
    context.signal.throwIfAborted()
    await ports.investigator.investigate(structuredClone(unit), forRole(unit, context))
    const decision = await findDecision(context)
    if (decision) return decision
    throw new OperationError(OperationErrorCode.MalformedOutput, "The Investigator ended without recording a decision")
  }

  async function perform(unit: CognitiveWorkUnit, context: ExecutionContext, { closing }: AttemptOptions) {
    const earlier = await findDecision(context)
    if (!earlier && closing) throw exhausted(closing.lastFailure)
    const decision = earlier ?? (await decide(unit, context))
    checkSeeds(unit, decision.record.results.map(({ seed }) => seed))
    await ports.finishJudgment(decision, context).catch(error => {
      throw closing && error instanceof OperationError ? stillDecided(error) : error
    })
  }

  return async (task: OwnedTask, options: AttemptOptions = {}): Promise<void> => {
    // Nothing that the caller or the role does to its unit later changes what the decision must answer.
    const assigned = structuredClone(task)
    const invocation = await resume(assigned)
    const runner = ports.runnerFor({ taskId: assigned.taskId, claim: assigned.claim })
    await runner.run(invocation, context => perform(assigned.unit, context, options), options.stop)
  }
}
export type Investigation = ReturnType<typeof createInvestigation>

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

const describe = (failure: OperationFailure | null) =>
  failure ? `The last failure was ${failure.code}: ${failure.message}` : "The last attempt stopped without a result."

const exhausted = (lastFailure: OperationFailure | null) =>
  new OperationError(OperationErrorCode.BudgetExhausted, `No attempt is left and nothing was decided. ${describe(lastFailure)}`)

const stillDecided = (error: OperationError) =>
  new OperationError(error.code, `No attempt is left, but a recorded decision is waiting. ${describe(error.toFailure())}`)

// The task ID can come from a person, who may name other seeds than the first time.
function checkSeeds(unit: CognitiveWorkUnit, answered: CognitiveWorkUnit["seeds"]): void {
  const { missing, unexpected } = findSeedGaps(unit.seeds, answered)
  const different = [...missing, ...unexpected].map(beliefKey)
  if (different.length > 0) throw invalid(`The recorded decision is about other seeds: ${different.join(", ")}`)
}

// The role gets its own copies of the invocation data, so nothing it changes reaches the commit, Trace or a later task.
// The signal and the allowance stay shared, because they must keep working while it runs.
const forRole = (unit: CognitiveWorkUnit, context: ExecutionContext): ExecutionContext => ({
  ...context,
  actor: { ...context.actor },
  causes: [...context.causes],
  budget: { ...context.budget },
  trace: judgingFor(unit, context.trace),
})

// A role could hand in its judgment with another unit than the one it got. The judgment is checked against `assigned`.
const judgingFor = (assigned: CognitiveWorkUnit, trace: TraceRecorder): TraceRecorder => ({
  record: event => trace.record(event),
  recordJudgment: (_, judgment) => trace.recordJudgment(assigned, judgment),
})
