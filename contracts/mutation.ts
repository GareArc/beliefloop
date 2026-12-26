import { z } from "zod"
import { type ActorContext, ActorKind, ActorRef } from "./actor"
import { Belief, BeliefDraft, BeliefKind, BeliefRef } from "./cognition/belief"
import { PreparedSource } from "./cognition/source"
import { hasDuplicates, Id, Text, type ValueOf, Watermark } from "./primitives"
import type { ReadOutcome } from "./read"

export const MutationType = { Create: "create", Retire: "retire" } as const
export type MutationType = ValueOf<typeof MutationType>

// What stands in for a retired Belief: a current one, or what the mutation at this index of the same batch creates.
export const Replacement = z.union([
  z.strictObject({ ref: BeliefRef }),
  z.strictObject({ mutationIndex: z.int().nonnegative() }),
])
export type Replacement = z.infer<typeof Replacement>

// Content never changes. A correction creates a new Belief and retires the old one, in one batch if one producer does
// both, and the retirement can then name its replacement. `target` is the head that the producer read.
export const Mutation = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal(MutationType.Create), draft: BeliefDraft }),
  z.strictObject({
    type: z.literal(MutationType.Retire),
    target: BeliefRef,
    reason: Text,
    replacement: Replacement.optional(),
  }),
])
export type Mutation = z.infer<typeof Mutation>

const retired = (mutations: Mutation[]) => mutations.filter(mutation => mutation.type === MutationType.Retire)

export const Mutations = z
  .array(Mutation)
  .refine(
    mutations => !hasDuplicates(retired(mutations), ({ target }) => target.belief_id),
    "must not retire the same Belief twice",
  )
  .refine(mutations => {
    const ids = new Set(retired(mutations).map(({ target }) => target.belief_id))
    return retired(mutations).every(({ replacement }) => {
      if (!replacement) return true
      return "ref" in replacement
        ? !ids.has(replacement.ref.belief_id)
        : mutations[replacement.mutationIndex]?.type === MutationType.Create
    })
  }, "a replacement must be a Belief that this batch creates, or one that it does not retire")

export function citesEverySource(sources: PreparedSource[], drafts: BeliefDraft[]): boolean {
  const cited = new Set(drafts.flatMap(draft => draft.basis.source_refs.map(ref => ref.source_id)))
  return sources.every(({ source }) => cited.has(source.id))
}

export const PreparedSources = z
  .array(PreparedSource)
  .refine(sources => !hasDuplicates(sources, ({ source }) => source.id), "must not repeat a snapshot ID")

// A retry reuses `operation_id` with an identical payload. `causes` holds the IDs of the operations that triggered this
// one. Trace follows them to find the root, so no root is stored. They are not evidence.
export const MutationBatch = z
  .strictObject({
    operation_id: Id,
    actor: ActorRef,
    causes: z.array(Id),
    sources: PreparedSources.optional(),
    mutations: Mutations.min(1, "must contain a mutation"),
  })
  .refine(
    batch =>
      citesEverySource(
        batch.sources ?? [],
        batch.mutations.flatMap(mutation => (mutation.type === MutationType.Create ? [mutation.draft] : [])),
      ),
    { path: ["sources"], error: "must not carry a capture that no draft cites" },
  )
export type MutationBatch = z.infer<typeof MutationBatch>

type WritePermission = {
  attachSources: boolean
  create: readonly BeliefKind[]
  retire: boolean
}

const READ_ONLY: WritePermission = { attachSources: false, create: [], retire: false }

// New evidence or a new statement is a new Belief, and Dream can retire the one it replaces. People and agents write
// through a Provider.
const WRITE_PERMISSIONS: Readonly<Record<ActorKind, WritePermission>> = {
  [ActorKind.Provider]: { ...READ_ONLY, attachSources: true, create: [BeliefKind.Observed, BeliefKind.Asserted] },
  [ActorKind.Investigator]: { ...READ_ONLY, create: [BeliefKind.Inferred] },
  [ActorKind.Skeptic]: { ...READ_ONLY, create: [BeliefKind.Inferred] },
  [ActorKind.Dream]: { ...READ_ONLY, create: [BeliefKind.Inferred], retire: true },
  [ActorKind.Distiller]: READ_ONLY,
  [ActorKind.Human]: READ_ONLY,
  [ActorKind.Agent]: READ_ONLY,
  [ActorKind.Assistant]: READ_ONLY,
}

// Says why a role may not submit this batch. Lifecycle answers `forbidden`.
export function findForbiddenWrite({ actor, sources = [], mutations }: MutationBatch): string | null {
  const permission = WRITE_PERMISSIONS[actor.kind]
  if (sources.length > 0 && !permission.attachSources) return `${actor.kind} cannot attach captures`
  for (const mutation of mutations) {
    if (mutation.type === MutationType.Retire) {
      if (!permission.retire) return `${actor.kind} cannot retire Beliefs`
      continue
    }
    const { kind } = mutation.draft
    if (!permission.create.includes(kind)) return `${actor.kind} cannot create ${kind} Beliefs`
  }
  return null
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
  causes: z.array(Id),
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
  // `batch.actor` must equal `context.actor`. The batch states who acted; only wiring can prove it.
  // Look the operation ID up before any check against stored state, so that a late retry still succeeds.
  commit(batch: MutationBatch, context: ActorContext): Promise<MutationResult>
  // Settles an uncertain write without resubmitting it.
  findCommit(operationId: Id): Promise<ReadOutcome<Commit>>
}

// `revisions[i]` is the content of `commit.changes[i].after`.
export const CommitFeedEntry = z.strictObject({ commit: Commit, revisions: z.array(Belief).min(1) })
export type CommitFeedEntry = z.infer<typeof CommitFeedEntry>

export interface CommitFeed {
  read(input: { after: Watermark; limit: number }): Promise<CommitFeedEntry[]>
  // Every current head, retired ones included, as of one watermark. Replay from there to rebuild.
  snapshot(): Promise<{ watermark: Watermark; heads: Belief[] }>
}
