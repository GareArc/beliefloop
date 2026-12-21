import {
  ActorKind,
  type ActorRef,
  beliefKey,
  type CognitiveWorkUnit,
  type ExecutionContext,
  findSeedGaps,
  type InvocationContext,
  type Investigator,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type ProjectionMonitor,
  ReadStatus,
  type RecordedJudgment,
  type RunBudget,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
} from "../../contracts"
import { breakDownUsage, tracedCall, type TraceStore } from "../modules/trace"
import type { InvestigationTask } from "./dispatch-store"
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
  runner: StoppableRunner
  // An attempt without a recorded judgment fails. Every other attempt ends by finishing what is recorded, so a missing
  // commit or publication is made up for. That changes nothing if the Investigator already did both, because the
  // operation ID is the same.
  investigator: Investigator
  finishJudgment: FinishJudgment
  monitor: ProjectionMonitor
  traces: Pick<TraceStore, "runsOf" | "findRun">
  reader: Pick<TraceReader, "findJudgment">
  // Says whether the calls of a model profile cost nothing, because this machine does the work.
  isFree(profile: string): boolean
  limits: InvestigationLimits
}

export type AttemptOptions = {
  stop?: AbortSignal
  // The last attempt of a task that used up its attempts. It can finish a recorded judgment, but not infer one.
  closing?: { lastFailure: OperationFailure | null }
}

// Makes one attempt at a task and resolves once its decision is committed and published. Runtime and the CLI share it.
export function createInvestigation(ports: InvestigationPorts) {
  const { limits } = ports

  // A later attempt must repeat the commit of the first one exactly and can only spend what is left. So both come from
  // what the first attempt recorded, even if the configuration has changed since. Only the deadline is always new.
  async function resume({ taskId, unit, causes }: InvestigationTask): Promise<InvocationContext> {
    const runIds = await ports.traces.runsOf(taskId)
    const runs = await Promise.all(runIds.map(runId => ports.traces.findRun(runId)))
    const events = runs.flatMap(run => run?.events ?? [])
    const maxTokens = unit.seeds.length === 1 ? limits.tokensForOneSeed : limits.tokensForManySeeds
    const original = firstInvocation(events) ?? {
      causes,
      actor: INVESTIGATOR,
      budget: { maxTokens, maxModelCalls: limits.modelCalls },
    }
    if (original.actor.kind !== ActorKind.Investigator) throw invalid("This task belongs to another role")
    const { actor, budget } = original
    const left = subtract(budget, spentBy(events, ports.isFree))
    return { taskId, causes: original.causes, actor, budget: { ...left, timeoutMs: limits.timeoutMs } }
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
    await ports.investigator.investigate(structuredClone(unit), { ...context, trace: judgingOnly(unit, context.trace) })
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

  return async (task: InvestigationTask, options: AttemptOptions = {}): Promise<void> => {
    // Nothing that the caller or the role does to its unit later changes what the decision must answer.
    const assigned = structuredClone(task)
    const invocation = await resume(assigned)
    await ports.runner.run(invocation, context => perform(assigned.unit, context, options), options.stop)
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

// The role may record its judgment for another unit than the one it got. It is checked against `assigned` instead.
const judgingOnly = (assigned: CognitiveWorkUnit, trace: TraceRecorder): TraceRecorder => ({
  record: event => trace.record(event),
  recordJudgment: (_, judgment) => trace.recordJudgment(assigned, judgment),
})

const isNamed = (name: TraceEventName) => (event: TraceEvent) => event.name === name

function firstInvocation(events: TraceEvent[]): InvocationContext | undefined {
  const started = events.find(isNamed(TraceEventName.RunStarted))
  return started && TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(started.data).invocation
}

// A call without an end used one call and an unknown number of tokens.
function spentBy(events: TraceEvent[], isFree: InvestigationPorts["isFree"]) {
  const starts = events
    .filter(isNamed(TraceEventName.CallStarted))
    .map(({ data }) => TRACE_EVENT_DATA[TraceEventName.CallStarted].parse(data))
  const free = new Set(starts.filter(({ model }) => model && isFree(model.profile)).map(({ callId }) => callId))
  const charged = events.filter(({ data }) => !free.has((data as { callId?: string } | null)?.callId ?? ""))
  const lines = breakDownUsage(charged)
  return {
    modelCalls: lines.reduce((total, { calls }) => total + calls, 0),
    tokens: lines.reduce((total, { tokens }) => total + tokens.totalTokens.known, 0),
  }
}

const subtract = (
  { maxTokens, maxModelCalls }: Pick<RunBudget, "maxTokens" | "maxModelCalls">,
  spent: ReturnType<typeof spentBy>,
) => ({
  maxTokens: Math.max(0, maxTokens - spent.tokens),
  maxModelCalls: Math.max(0, maxModelCalls - spent.modelCalls),
})
