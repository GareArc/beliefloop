import { z } from "zod"
import { AccessLabels, ActorKind, ActorRef, type AuthorizationContext } from "./authorization"
import { Belief, BeliefDraft, BeliefKind, BeliefRef } from "./cognition/belief"
import { PreparedSource } from "./cognition/source"
import { hasDuplicates, Id, Text, type ValueOf, Watermark } from "./primitives"

export const MutationType = { Create: "create", Revise: "revise", Retire: "retire" } as const
export type MutationType = ValueOf<typeof MutationType>

// A revise draft is the complete next revision, not a patch. `target` is the head the producer read.
export const Mutation = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal(MutationType.Create), draft: BeliefDraft }),
  z.strictObject({ type: z.literal(MutationType.Revise), target: BeliefRef, draft: BeliefDraft }),
  z.strictObject({ type: z.literal(MutationType.Retire), target: BeliefRef, reason: Text }),
])
export type Mutation = z.infer<typeof Mutation>

export const Mutations = z.array(Mutation).refine(mutations => {
  const targets = mutations.flatMap(mutation => (mutation.type === MutationType.Create ? [] : [mutation.target]))
  return !hasDuplicates(targets, target => target.belief_id)
}, "must not change the same Belief twice")

export function citesEverySource(sources: PreparedSource[], drafts: BeliefDraft[]): boolean {
  const cited = new Set(drafts.flatMap(draft => draft.basis.source_refs.map(ref => ref.source_id)))
  return sources.every(({ source }) => cited.has(source.id))
}

export const PreparedSources = z
  .array(PreparedSource)
  .refine(sources => !hasDuplicates(sources, ({ source }) => source.id), "must not repeat a snapshot ID")

// `operation_id` is unique in a workspace. A retry reuses it with an identical payload.
export const MutationBatch = z
  .strictObject({
    operation_id: Id,
    actor: ActorRef,
    root_id: Id,
    cause_id: Id,
    sources: PreparedSources.optional(),
    mutations: Mutations.min(1, "must contain a mutation"),
  })
  .refine(
    batch =>
      citesEverySource(
        batch.sources ?? [],
        batch.mutations.flatMap(mutation => (mutation.type === MutationType.Retire ? [] : [mutation.draft])),
      ),
    { path: ["sources"], error: "must not carry a capture that no draft cites" },
  )
export type MutationBatch = z.infer<typeof MutationBatch>

export type WritePermission = {
  mutations: readonly MutationType[]
  createKinds: readonly BeliefKind[]
  attachSources: boolean
}

const ALL_MUTATIONS = Object.values(MutationType)
const ALL_KINDS = Object.values(BeliefKind)
const READ_ONLY: WritePermission = { mutations: [], createKinds: [], attachSources: false }

// Lifecycle enforces this and answers `forbidden`. People and agents write through a Provider.
export const WRITE_PERMISSIONS: Readonly<Record<ActorKind, WritePermission>> = {
  [ActorKind.Provider]: { mutations: [MutationType.Create], createKinds: ALL_KINDS, attachSources: true },
  [ActorKind.Investigator]: { mutations: ALL_MUTATIONS, createKinds: [BeliefKind.Inferred], attachSources: false },
  [ActorKind.Dream]: { mutations: ALL_MUTATIONS, createKinds: ALL_KINDS, attachSources: false },
  [ActorKind.Human]: READ_ONLY,
  [ActorKind.Agent]: READ_ONLY,
}

export const BeliefChange = z
  .strictObject({ before: BeliefRef.nullable(), after: BeliefRef })
  .refine(
    ({ before, after }) =>
      before
        ? before.belief_id === after.belief_id && after.revision === before.revision + 1
        : after.revision === 1,
    "must create revision 1 or advance one Belief by one revision",
  )
export type BeliefChange = z.infer<typeof BeliefChange>

// `changes[i]` is the result of `mutations[i]`.
export const Commit = z.strictObject({
  operation_id: Id,
  watermark: z.int().positive(),
  actor: ActorRef,
  root_id: Id,
  cause_id: Id,
  changes: z.array(BeliefChange).min(1),
})
export type Commit = z.infer<typeof Commit>

export const MutationStatus = {
  Committed: "committed",
  Invalid: "invalid",
  Forbidden: "forbidden",
  Conflict: "conflict",
  IdempotencyMismatch: "idempotency_mismatch",
  Unavailable: "unavailable",
} as const
export type MutationStatus = ValueOf<typeof MutationStatus>

const MUTATION_REJECTIONS = [
  z.strictObject({
    status: z.literal(MutationStatus.Invalid),
    issues: z.array(z.strictObject({ path: z.array(z.union([z.string(), z.int()])), message: Text })).min(1),
  }),
  z.strictObject({ status: z.literal(MutationStatus.Forbidden), reason: Text }),
  z.strictObject({
    status: z.literal(MutationStatus.Conflict),
    conflicts: z.array(z.strictObject({ target: BeliefRef, head: BeliefRef })).min(1),
  }),
  z.strictObject({ status: z.literal(MutationStatus.IdempotencyMismatch), operation_id: Id }),
  // The write may have happened. Retry with the same operation ID and payload, or look the commit up.
  z.strictObject({ status: z.literal(MutationStatus.Unavailable), reason: Text }),
] as const

export const MutationRejection = z.discriminatedUnion("status", MUTATION_REJECTIONS)
export type MutationRejection = z.infer<typeof MutationRejection>

export const MutationResult = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal(MutationStatus.Committed), commit: Commit }),
  ...MUTATION_REJECTIONS,
])
export type MutationResult = z.infer<typeof MutationResult>

export interface LifecycleManager {
  // `batch.actor` must equal `authorization.actor`. The batch states who acted; only wiring can prove it.
  // Look the operation ID up before any check against stored state, so that a late retry still succeeds.
  commit(batch: MutationBatch, authorization: AuthorizationContext): Promise<MutationResult>
  // Settles an uncertain write without resubmitting it.
  findCommit(operationId: Id, authorization: AuthorizationContext): Promise<Commit | null>
}

export const CommittedRevision = z.strictObject({ belief: Belief, access_labels: AccessLabels })
export type CommittedRevision = z.infer<typeof CommittedRevision>

// `revisions[i]` is the content of `commit.changes[i].after`.
export const CommitFeedEntry = z.strictObject({ commit: Commit, revisions: z.array(CommittedRevision).min(1) })
export type CommitFeedEntry = z.infer<typeof CommitFeedEntry>

// Unfiltered and trusted: wire it only into projection sync, Runtime and the server side of event streams.
// Those consumers filter by `access_labels` before anything reaches a role or a person.
export interface CommitFeed {
  read(input: { workspaceId: Id; after: Watermark; limit: number }): Promise<CommitFeedEntry[]>
  // Every current head, retired ones included, as of one watermark. Replay from there to rebuild.
  snapshot(workspaceId: Id): Promise<{ watermark: Watermark; heads: CommittedRevision[] }>
}
