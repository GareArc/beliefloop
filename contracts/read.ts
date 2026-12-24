import { z } from "zod"
import { Belief, beliefKey, BeliefRef, BeliefState } from "./cognition/belief"
import { Source, SourceRef } from "./cognition/source"
import type { CallScope } from "./model"
import { hasDuplicates, JsonSchema, JsonValue, Text, type ValueOf, Watermark } from "./primitives"

export const ReadStatus = { Ok: "ok", NotFound: "not_found" } as const
export type ReadStatus = ValueOf<typeof ReadStatus>

// An exact lookup either finds its record or does not. An outage rejects with OperationError.
export type ReadOutcome<T> = { status: typeof ReadStatus.Ok; value: T } | { status: typeof ReadStatus.NotFound }

export const BeliefRead = z.strictObject({ belief: Belief, head: BeliefRef })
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
  get(ref: BeliefRef): Promise<ReadOutcome<BeliefRead>>
  readSource(ref: SourceRef, options?: { maxBytes?: number }): Promise<ReadOutcome<SourceRead>>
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

export const ProjectionProgress = z.strictObject({
  projection: Text,
  checkpoint: Watermark,
  status: z.enum(ProjectionStatus),
})
export type ProjectionProgress = z.infer<typeof ProjectionProgress>

export interface ProjectionMonitor {
  // Resolves when every projection that search uses has reached `watermark`, or after `timeoutMs`. Either way it
  // returns the progress it saw. Runtime waits once before a run, records the answer in Trace and then starts.
  waitFor(watermark: Watermark, timeoutMs: number, signal?: AbortSignal): Promise<ProjectionProgress[]>
}

export const ProjectionReadResult = ProjectionProgress.extend({
  coverage: Text,
  limitations: z.array(Text),
  hits: z.array(BeliefRef),
  native_context: JsonValue.optional(),
})
export type ProjectionReadResult = z.infer<typeof ProjectionReadResult>

// Hits are candidates in rank order. An empty list proves nothing: check the contributions, because a projection that
// is `not_ready` says so there.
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

// Whether the revision that was read is the Active head of its Belief.
export const isCurrent = ({ belief, head }: BeliefRead): boolean =>
  belief.state === BeliefState.Active && head.revision === belief.revision

// Whether an empty answer means that nothing was found. It does not if an index could not answer.
export const isAnswered = ({ hits, contributions }: SearchResult): boolean =>
  hits.length > 0 || (contributions.length > 0 && contributions.every(({ status }) => status !== ProjectionStatus.NotReady))

export const CapabilityDescriptor = z.strictObject({ name: Text, description: Text, input_schema: JsonSchema })
export type CapabilityDescriptor = z.infer<typeof CapabilityDescriptor>

// Reads use whatever state the projections have. They never wait and never refuse because of lag. `scope` carries the
// budget and the recorder to paid work inside a read, such as a remote query embedding.
export interface CognitiveRead extends CanonicalReader {
  search(query: SearchQueryInput, scope: CallScope): Promise<SearchResult>
  listCapabilities(): Promise<CapabilityDescriptor[]>
  // Rejects with `unsupported_capability` for a name that `listCapabilities` does not return.
  invoke(capability: string, input: JsonValue, scope: CallScope): Promise<ProjectionReadResult>
}
