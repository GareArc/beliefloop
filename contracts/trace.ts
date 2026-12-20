import { z } from "zod"
import type { AuthorizationContext } from "./authorization"
import { Belief, BeliefRef } from "./cognition/belief"
import { Source, SourceRef } from "./cognition/source"
import { InvocationContext } from "./execution"
import { OperationFailure } from "./failure"
import { CognitiveWorkUnit, findSeedGaps, JudgmentRecord, SeedOutcome } from "./judgment"
import { ModelCharge, type RunUsage } from "./model"
import { Commit } from "./mutation"
import { Id, JsonValue, Text, Timestamp, TraceRef, type ValueOf } from "./primitives"
import type { CognitiveRead, ReadOutcome } from "./read"
import { Review } from "./review"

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
  RunEnded: "run.ended",
} as const
export type TraceEventName = ValueOf<typeof TraceEventName>

export const RunStatus = { Completed: "completed", Failed: "failed", Cancelled: "cancelled" } as const
export type RunStatus = ValueOf<typeof RunStatus>

// Recorded before the first write. Candidates that were read but not adopted stay out of every Basis and binding.
// The event's `links` list every read, including those behind a seed with no finding.
// `unit` is the request as the service received it, never the model's copy. `seeds` answers all of it: a seed
// that no repair could settle is recorded as unresolved, not left out.
export const RecordedJudgment = z
  .strictObject({
    unit: CognitiveWorkUnit,
    judgment: JudgmentRecord,
    seeds: z.array(SeedOutcome),
    unknowns: z.array(Text),
  })
  .refine(
    ({ unit, seeds }) => {
      const gaps = findSeedGaps(unit.seeds, seeds.map(({ seed }) => seed))
      return Object.values(gaps).every(refs => refs.length === 0)
    },
    { path: ["seeds"], error: "must answer every requested seed revision exactly once" },
  )
  .refine(
    ({ judgment, seeds }) =>
      seeds.every(
        seed =>
          seed.mutationIndexes.every(index => index < judgment.mutations.length) &&
          seed.reviewIndexes.every(index => index < judgment.reviews.length),
      ),
    { path: ["seeds"], error: "must point at outputs of this judgment" },
  )
  .refine(
    ({ judgment, seeds }) =>
      judgment.mutations.every((_, index) => seeds.some(seed => seed.mutationIndexes.includes(index))) &&
      judgment.reviews.every((_, index) => seeds.some(seed => seed.reviewIndexes.includes(index))),
    { path: ["seeds"], error: "must trace every output to a seed" },
  )
export type RecordedJudgment = z.infer<typeof RecordedJudgment>

// `callId` joins the start and end of one physical call and is unique in its run. Calls may interleave.
// Inputs and outputs hold Source references instead of bytes, and never secrets or private reasoning.
export const TRACE_EVENT_DATA = {
  [TraceEventName.RunStarted]: z.strictObject({ invocation: InvocationContext }),
  [TraceEventName.CallStarted]: z.strictObject({ callId: Id, operation: Text, input: JsonValue }),
  [TraceEventName.CallEnded]: z.strictObject({
    callId: Id,
    output: JsonValue.nullable(),
    failure: OperationFailure.nullable(),
    model: ModelCharge.optional(),
  }),
  [TraceEventName.JudgmentRecorded]: RecordedJudgment,
  [TraceEventName.RunEnded]: z
    .strictObject({ status: z.enum(RunStatus), failure: OperationFailure.nullable() })
    .refine(({ status, failure }) => (status === RunStatus.Completed) === (failure === null), {
      path: ["failure"],
      error: "must be present exactly when the run did not complete",
    }),
} as const satisfies Record<TraceEventName, z.ZodType>
export type TraceEventData<N extends TraceEventName> = z.infer<(typeof TRACE_EVENT_DATA)[N]>

// Bound to one run. It assigns the sequence and the timestamp, and resolves once the event is durable.
// The first judgment recorded for an operation wins. Recording another rejects with `already_decided`,
// and the caller continues from `findJudgment`.
export interface TraceRecorder {
  record<N extends TraceEventName>(event: {
    name: N
    data: TraceEventData<N>
    links?: TraceRef[]
  }): Promise<TraceRef>
}

// Instrumentation wraps a port so that a role gets the recorded snapshot's reference with each result.
export type Traced<T> = { result: T; trace: TraceRef }
export type TracedCognitiveRead = {
  [M in keyof CognitiveRead]: (
    ...args: Parameters<CognitiveRead[M]>
  ) => Promise<Traced<Awaited<ReturnType<CognitiveRead[M]>>>>
}

export const TraceTarget = z.union([
  z.strictObject({ reviewId: Id }),
  z.strictObject({ belief: BeliefRef }),
  z.strictObject({ runId: Id }),
])
export type TraceTarget = z.infer<typeof TraceTarget>

export const UnavailableReason = { Missing: "missing", Restricted: "restricted" } as const
export type UnavailableReason = ValueOf<typeof UnavailableReason>

// Recorded facts only. Anything that was referenced but not returned is listed in `unavailable`.
export const TraceResolution = z.strictObject({
  events: z.array(TraceEvent),
  beliefs: z.array(Belief),
  sources: z.array(Source),
  commits: z.array(Commit),
  reviews: z.array(Review),
  unavailable: z.array(
    z.strictObject({
      reference: z.union([TraceTarget, TraceRef, SourceRef]),
      reason: z.enum(UnavailableReason),
    }),
  ),
})
export type TraceResolution = z.infer<typeof TraceResolution>

// An event needs the access labels of the run that recorded it. Beliefs and Sources keep their own rule.
export interface TraceReader {
  // Explaining a Belief is a deterministic view of this result, so it needs no port of its own.
  resolve(target: TraceTarget, authorization: AuthorizationContext): Promise<TraceResolution>
  // Recovers the decision of an interrupted attempt without another model call. It needs the labels of the run
  // that recorded it. `forbidden` is not `not_found`: the caller must stop, not decide again.
  findJudgment(
    operationId: Id,
    authorization: AuthorizationContext,
  ): Promise<ReadOutcome<{ trace: TraceRef; recorded: RecordedJudgment }>>
  // The only place that adds usage up. One entry per model that the run called.
  usage(runId: Id, authorization: AuthorizationContext): Promise<RunUsage[]>
}
