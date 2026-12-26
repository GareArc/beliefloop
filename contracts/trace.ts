import { z } from "zod"
import { Belief, BeliefRef } from "./cognition/belief"
import { Source, SourceRef } from "./cognition/source"
import { InvocationContext } from "./execution"
import { OperationFailure } from "./failure"
import { type CognitiveWorkUnit, type Judgment, JudgmentRecord, type ReturnedReferences } from "./judgment"
import { inside, LegacyRevise, withCurrentChanges, withCurrentState } from "./legacy"
import { type CallScope, ModelAttempt, ModelCharge, type RunUsage } from "./model"
import { Commit, Mutation } from "./mutation"
import { Id, JsonValue, Text, Timestamp, TraceRef, type ValueOf } from "./primitives"
import { BeliefRead, type CognitiveRead, isAnswered, isCurrent, ProjectionReadResult, type ReadOutcome, SearchResult, SourceRead } from "./read"
import { Review } from "./review"
import { Disposition, TicketRecord } from "./ticket"

// The stored envelope. `name` stays open so that readers keep working when a later version adds events.
export const TraceEvent = z.strictObject({
  ...TraceRef.shape,
  timestamp: Timestamp,
  name: Text,
  links: z.array(TraceRef),
  data: JsonValue,
})
export type TraceEvent = z.infer<typeof TraceEvent>

export const TraceEventName = {
  RunStarted: "run.started",
  CallStarted: "call.started",
  CallEnded: "call.ended",
  JudgmentRecorded: "judgment.recorded",
  MaintenanceRecorded: "maintenance.recorded",
  DispositionRecorded: "disposition.recorded",
  RunEnded: "run.ended",
} as const
export type TraceEventName = ValueOf<typeof TraceEventName>

export const RunStatus = { Completed: "completed", Failed: "failed", Cancelled: "cancelled" } as const
export type RunStatus = ValueOf<typeof RunStatus>

// What a Dream strategy submitted, recorded before the write. `reads` are the calls that led to that one change. A draft
// carries its evidence in its Basis, and a retirement carries its reason.
const maintenanceOf = <M extends z.ZodType>(mutation: M) =>
  z.strictObject({ operationId: Id, changes: z.array(z.strictObject({ mutation, reads: z.array(TraceRef) })).min(1) })
export const Maintenance = maintenanceOf(Mutation)
export type Maintenance = z.infer<typeof Maintenance>
// For reading: it also accepts what was recorded before version 0.6. New events pass `Maintenance`.
export const RecordedMaintenance = z.preprocess(withCurrentChanges, maintenanceOf(z.union([Mutation, LegacyRevise])))
export type RecordedMaintenance = z.infer<typeof RecordedMaintenance>

// `callId` joins the start and end of one physical call and is unique in its run. Calls may interleave. Both events of a
// model call have `model`, so a call without an end is still known as one.
// Inputs and outputs hold Source references instead of bytes, and never secrets or private reasoning.
// These schemas read every event that was ever recorded. Two of them also read the words of versions before 0.6.
export const TRACE_EVENT_DATA = {
  [TraceEventName.RunStarted]: z.strictObject({ invocation: InvocationContext }),
  [TraceEventName.CallStarted]: z.strictObject({
    callId: Id,
    operation: Text,
    input: JsonValue,
    model: ModelAttempt.optional(),
  }),
  [TraceEventName.CallEnded]: z.strictObject({
    callId: Id,
    output: JsonValue.nullable(),
    failure: OperationFailure.nullable(),
    model: ModelCharge.optional(),
  }),
  [TraceEventName.JudgmentRecorded]: JudgmentRecord,
  [TraceEventName.MaintenanceRecorded]: RecordedMaintenance,
  [TraceEventName.DispositionRecorded]: Disposition,
  [TraceEventName.RunEnded]: z
    .strictObject({ status: z.enum(RunStatus), failure: OperationFailure.nullable() })
    .refine(({ status, failure }) => (status === RunStatus.Completed) === (failure === null), {
      path: ["failure"],
      error: "must be present exactly when the run did not complete",
    }),
} as const satisfies Record<TraceEventName, z.ZodType>
export type TraceEventData<N extends TraceEventName> = z.infer<(typeof TRACE_EVENT_DATA)[N]>
// What a new event may hold.
export type NewTraceEventData<N extends TraceEventName> = N extends typeof TraceEventName.MaintenanceRecorded
  ? Maintenance
  : TraceEventData<N>

const RecordedBeliefRead = z.preprocess(inside("belief", withCurrentState), BeliefRead)
const NOTHING: ReturnedReferences = { candidates: [], beliefs: [], sources: [] }
const RECORDED_READS: z.ZodType<ReturnedReferences>[] = [
  SearchResult.transform(({ hits }) => ({ ...NOTHING, candidates: hits })),
  ProjectionReadResult.transform(({ hits }) => ({ ...NOTHING, candidates: hits })),
  z.object({ value: RecordedBeliefRead }).transform(({ value: { belief, head } }) => ({
    ...NOTHING,
    beliefs: [{ ref: { belief_id: belief.id, revision: belief.revision }, kind: belief.kind, isCurrent: isCurrent({ belief, head }) }],
  })),
  z.object({ value: SourceRead.omit({ bytes: true }) }).transform(({ value: { ref, complete } }) => ({
    ...NOTHING,
    sources: [{ ref, complete }],
  })),
]

// What a completed read returned, which can be nothing. Null for an event that is not one. A model's answer never is,
// even if it looks like a search result.
export function referencesIn(event: TraceEvent): ReturnedReferences | null {
  if (event.name !== TraceEventName.CallEnded) return null
  const { output, failure, model } = TRACE_EVENT_DATA[TraceEventName.CallEnded].parse(event.data)
  if (failure || model) return null
  for (const read of RECORDED_READS) {
    const parsed = read.safeParse(output)
    if (parsed.success) return parsed.data
  }
  return NOTHING
}

// Whether this event is a completed search that was answered, even with nothing.
export function isAnsweredSearch(event: TraceEvent): boolean {
  if (event.name !== TraceEventName.CallEnded) return false
  const { output, failure, model } = TRACE_EVENT_DATA[TraceEventName.CallEnded].parse(event.data)
  if (failure || model) return false
  const searched = SearchResult.safeParse(output)
  if (searched.success) return isAnswered(searched.data)
  const invoked = ProjectionReadResult.safeParse(output)
  return invoked.success && isAnswered({ hits: invoked.data.hits, contributions: [invoked.data] })
}

// Bound to one run. It assigns the sequence and the timestamp, and resolves once the event is durable.
export interface TraceRecorder {
  // Rejects with `invalid_input` a disposition for which `findDispositionProblem` finds a problem.
  record<N extends Exclude<TraceEventName, typeof TraceEventName.JudgmentRecorded>>(event: {
    name: N
    data: NewTraceEventData<N>
    links?: TraceRef[]
  }): Promise<TraceRef>
  // The only way to record a judgment, always under the operation ID of the run's task. It rejects with `forbidden`
  // unless the run's actor is one of `JUDGING_ROLES`, and with `invalid_input` if `findJudgmentProblem` finds one for
  // that actor. The unit itself is not stored.
  // The first judgment of an operation wins. Recording another rejects with `already_decided`, and the caller
  // continues from `findJudgment`.
  recordJudgment(unit: CognitiveWorkUnit, judgment: Judgment): Promise<RecordedJudgment>
}

export type RecordedJudgment = { trace: TraceRef; record: JudgmentRecord }

// Instrumentation wraps a port so that a role gets the recorded snapshot's reference with each result. The wrapper is
// bound to the run and passes its scope on, so a role cannot leave the budget out.
export type Traced<T> = { result: T; trace: TraceRef }
type WithoutScope<Args extends unknown[]> = Args extends [...infer Rest, CallScope] ? Rest : Args
export type TracedCognitiveRead = {
  [M in keyof CognitiveRead]: (
    ...args: WithoutScope<Parameters<CognitiveRead[M]>>
  ) => Promise<Traced<Awaited<ReturnType<CognitiveRead[M]>>>>
}

export const TraceTarget = z.union([
  z.strictObject({ ticketId: Id }),
  z.strictObject({ reviewId: Id }),
  z.strictObject({ belief: BeliefRef }),
  z.strictObject({ runId: Id }),
])
export type TraceTarget = z.infer<typeof TraceTarget>

// A later judgment that adopted a Belief which came from the resolution of a Ticket: it cites the Belief in the Basis of
// one output, or of a result without outputs, and then `outputIndex` is null. A search hit or an opened record is no
// reuse. `ticketId` names the Ticket that this output became, if it did.
export const TraceReuse = z.strictObject({
  belief: BeliefRef,
  judgment: TraceRef,
  operationId: Id,
  resultIndex: z.int().nonnegative(),
  outputIndex: z.int().nonnegative().nullable(),
  ticketId: Id.nullable(),
})
export type TraceReuse = z.infer<typeof TraceReuse>

// Recorded facts only. Anything that was referenced but not found is listed once in `unavailable`. An operation is found
// if it has a run or a commit.
export const TraceResolution = z.strictObject({
  events: z.array(TraceEvent),
  beliefs: z.array(Belief),
  sources: z.array(Source),
  commits: z.array(Commit),
  // Reviews are the findings that were delivered before there were Tickets.
  reviews: z.array(Review),
  tickets: z.array(TicketRecord).default([]),
  // Filled only for a Ticket as the target.
  reuse: z.array(TraceReuse).default([]),
  unavailable: z.array(z.union([TraceTarget, TraceRef, SourceRef, z.strictObject({ operationId: Id })])),
})
export type TraceResolution = z.infer<typeof TraceResolution>

export interface TraceReader {
  // Explaining a Belief is a deterministic view of this result, so it needs no port of its own.
  resolve(target: TraceTarget): Promise<TraceResolution>
  // Recovers the decision of an interrupted attempt without another model call.
  findJudgment(operationId: Id): Promise<ReadOutcome<RecordedJudgment>>
  // The only place that adds usage up. One entry per model that the run called.
  usage(runId: Id): Promise<RunUsage[]>
}
