import { z } from "zod"
import type { AuthorizationContext } from "./authorization"
import { beliefKey, BeliefRef } from "./cognition/belief"
import { Source, SourceRef } from "./cognition/source"
import { CommittedRevision } from "./mutation"
import { hasDuplicates, JsonSchema, JsonValue, Text, type ValueOf, Watermark } from "./primitives"
import type { TraceRecorder } from "./trace"

export const ReadStatus = {
  Ok: "ok",
  NotFound: "not_found",
  Forbidden: "forbidden",
  Behind: "behind",
  Unavailable: "unavailable",
} as const
export type ReadStatus = ValueOf<typeof ReadStatus>

export const ReadFailure = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal(ReadStatus.NotFound) }),
  z.strictObject({ status: z.literal(ReadStatus.Forbidden) }),
  // A required projection has not reached the required watermark, and the configured policy allows no fallback.
  z.strictObject({ status: z.literal(ReadStatus.Behind), required: Watermark, checkpoint: Watermark }),
  z.strictObject({ status: z.literal(ReadStatus.Unavailable), reason: Text }),
])
export type ReadFailure = z.infer<typeof ReadFailure>
export type ReadOutcome<T> = { status: typeof ReadStatus.Ok; value: T } | ReadFailure

export const BeliefRead = CommittedRevision.extend({ head: BeliefRef })
export type BeliefRead = z.infer<typeof BeliefRead>

// `bytes` is what `ref` names, cut to the caller's limit. `complete` is false if anything was cut.
export const SourceRead = z.strictObject({
  ref: SourceRef,
  source: Source,
  bytes: z.instanceof(Uint8Array),
  complete: z.boolean(),
})
export type SourceRead = z.infer<typeof SourceRead>

export interface CanonicalReader {
  // Returns the requested revision, and reports the current head without substituting it.
  get(ref: BeliefRef, authorization: AuthorizationContext): Promise<ReadOutcome<BeliefRead>>
  readSource(
    ref: SourceRef,
    authorization: AuthorizationContext,
    options?: { maxBytes?: number },
  ): Promise<ReadOutcome<SourceRead>>
}

export const SEARCH_LIMIT = { default: 10, max: 50 } as const

export const SearchQuery = z.strictObject({
  text: Text,
  scope: Text.optional(),
  limit: z.int().min(1).max(SEARCH_LIMIT.max).default(SEARCH_LIMIT.default),
  include_retired: z.boolean().default(false),
})
export type SearchQuery = z.infer<typeof SearchQuery>
export type SearchQueryInput = z.input<typeof SearchQuery>

export const ProjectionStatus = { Ready: "ready", Partial: "partial", NotReady: "not_ready" } as const
export type ProjectionStatus = ValueOf<typeof ProjectionStatus>

export const ProjectionReadResult = z.strictObject({
  projection: Text,
  checkpoint: Watermark,
  status: z.enum(ProjectionStatus),
  coverage: Text,
  limitations: z.array(Text),
  hits: z.array(BeliefRef),
  native_context: JsonValue.optional(),
})
export type ProjectionReadResult = z.infer<typeof ProjectionReadResult>

// Hits are candidates in rank order. Wiring decides whether M3 may fall back to a bounded canonical scan.
// If it does, the scan appears as its own contribution with its own coverage.
export const SearchResult = z
  .strictObject({ hits: z.array(BeliefRef), contributions: z.array(ProjectionReadResult) })
  .refine(result => !hasDuplicates(result.hits, beliefKey), { path: ["hits"], error: "must not repeat a reference" })
  .refine(
    result => {
      const contributed = new Set(result.contributions.flatMap(contribution => contribution.hits.map(beliefKey)))
      return result.hits.every(hit => contributed.has(beliefKey(hit)))
    },
    { path: ["hits"], error: "must come from a contribution" },
  )
export type SearchResult = z.infer<typeof SearchResult>

export const CapabilityDescriptor = z.strictObject({ name: Text, description: Text, input_schema: JsonSchema })
export type CapabilityDescriptor = z.infer<typeof CapabilityDescriptor>

// `minWatermark` is required so that no caller forgets it. A work unit supplies its own; pass 0 when none applies.
// `trace` lets M3 record paid work inside a read, such as a remote query embedding.
export type ReadContext = {
  authorization: AuthorizationContext
  minWatermark: Watermark
  signal?: AbortSignal
  trace?: TraceRecorder
}

export interface CognitiveRead {
  search(query: SearchQueryInput, context: ReadContext): Promise<ReadOutcome<SearchResult>>
  get(ref: BeliefRef, context: ReadContext): Promise<ReadOutcome<BeliefRead>>
  readSource(ref: SourceRef, context: ReadContext, options?: { maxBytes?: number }): Promise<ReadOutcome<SourceRead>>
  listCapabilities(context: ReadContext): Promise<CapabilityDescriptor[]>
  invoke(capability: string, input: JsonValue, context: ReadContext): Promise<ReadOutcome<ProjectionReadResult>>
}
