import { z } from "zod"
import { BeliefDraft } from "./cognition/belief"
import { SourceRef } from "./cognition/source"
import type { ExecutionContext } from "./execution"
import { OperationFailure } from "./failure"
import { citesEverySource, Commit, MutationRejection, PreparedSources } from "./mutation"
import type { ValueOf } from "./primitives"
import type { HumanSignal } from "./review"

// No drafts is a valid result: nothing is committed and the captures are dropped.
export const PreparedIngestion = z
  .strictObject({ sources: PreparedSources, drafts: z.array(BeliefDraft) })
  .refine(({ sources, drafts }) => drafts.length === 0 || citesEverySource(sources, drafts), {
    path: ["sources"],
    error: "must not carry a capture that no draft cites",
  })
export type PreparedIngestion = z.infer<typeof PreparedIngestion>

// A failed, refused or truncated extraction rejects with OperationError. It never returns an empty result.
export interface Provider<TSignal> {
  prepare(signal: TSignal, context: ExecutionContext): Promise<PreparedIngestion>
}

export const AdmissionStatus = {
  Admitted: "admitted",
  Empty: "empty",
  Rejected: "rejected",
  Failed: "failed",
} as const
export type AdmissionStatus = ValueOf<typeof AdmissionStatus>

// Only `admitted` wrote anything.
export const AdmissionResult = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal(AdmissionStatus.Admitted),
    commit: Commit,
    sources: z.array(SourceRef).min(1),
  }),
  z.strictObject({ status: z.literal(AdmissionStatus.Empty) }),
  z.strictObject({ status: z.literal(AdmissionStatus.Rejected), rejection: MutationRejection }),
  z.strictObject({ status: z.literal(AdmissionStatus.Failed), failure: OperationFailure }),
])
export type AdmissionResult = z.infer<typeof AdmissionResult>

// The reply is captured under exactly the labels of `context.authorization`. Trusted wiring narrows them first:
// to the Review's labels for an Answer, or to the target's for a Teach that names one.
export interface HumanSignalIntake {
  submit(signal: HumanSignal, context: ExecutionContext): Promise<AdmissionResult>
}
