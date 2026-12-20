import { z } from "zod"
import { AccessLabels, ActorKind, ActorRef, type AuthorizationContext } from "./authorization"
import { Belief, BeliefDraft, beliefKey, BeliefKind, BeliefRef, BeliefState } from "./cognition/belief"
import { PreparedSource, type SourceRef } from "./cognition/source"
import { hasDuplicates, Id, Text, type ValueOf, Watermark } from "./primitives"
import type { ReadOutcome } from "./read"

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

type WritePermission = {
  create: Partial<Record<BeliefKind, readonly BeliefDraft["state"][]>>
  maintain: boolean
  attachSources: boolean
}

const ANY_STATE = [BeliefState.Open, BeliefState.Held] as const
const READ_ONLY: WritePermission = { create: {}, maintain: false, attachSources: false }

// `maintain` covers revise and retire. People and agents write through a Provider.
const WRITE_PERMISSIONS: Readonly<Record<ActorKind, WritePermission>> = {
  [ActorKind.Provider]: {
    create: { [BeliefKind.Observed]: ANY_STATE, [BeliefKind.Asserted]: ANY_STATE },
    maintain: false,
    attachSources: true,
  },
  [ActorKind.Investigator]: { create: { [BeliefKind.Inferred]: ANY_STATE }, maintain: true, attachSources: false },
  [ActorKind.Skeptic]: { create: { [BeliefKind.Inferred]: [BeliefState.Open] }, maintain: false, attachSources: false },
  [ActorKind.Dream]: { create: { [BeliefKind.Inferred]: ANY_STATE }, maintain: true, attachSources: false },
  [ActorKind.Distiller]: READ_ONLY,
  [ActorKind.Human]: READ_ONLY,
  [ActorKind.Agent]: READ_ONLY,
}

// Says why a role may not submit this batch. Lifecycle answers `forbidden`.
export function findForbiddenWrite({ actor, sources = [], mutations }: MutationBatch): string | null {
  const permission = WRITE_PERMISSIONS[actor.kind]
  if (sources.length > 0 && !permission.attachSources) return `${actor.kind} cannot attach captures`
  for (const mutation of mutations) {
    if (mutation.type !== MutationType.Create) {
      if (!permission.maintain) return `${actor.kind} cannot ${mutation.type} Beliefs`
    } else if (!permission.create[mutation.draft.kind]?.includes(mutation.draft.state)) {
      return `${actor.kind} cannot create ${mutation.draft.state} ${mutation.draft.kind} Beliefs`
    }
  }
  return null
}

const DIMENSIONS = ["subject", "aspect", "claim", "scope"] as const

// Says why a draft may not replace `prior`. Lifecycle answers `invalid`. It cannot judge whether a Source really
// supports a claim, only that a changed factual claim cites a capture which the prior revision did not.
export function findRevisionProblem(actor: ActorKind, prior: Belief, draft: BeliefDraft): string | null {
  if (draft.kind !== prior.kind) return "kind is fixed for a Belief"
  const factual = prior.kind !== BeliefKind.Inferred
  const changed = DIMENSIONS.filter(dimension => draft[dimension] !== prior[dimension])
  const cited = new Set(prior.basis.source_refs.map(ref => ref.source_id))
  const addsSource = draft.basis.source_refs.some(ref => !cited.has(ref.source_id))
  if (factual && changed.length > 0 && !addsSource) return "a changed factual claim must cite a new Source"
  if (actor !== ActorKind.Dream) return null

  // Merging duplicates brings in new Sources, so for Dream they cannot justify different wording.
  if (factual && changed.length > 0) return `Dream cannot change the ${changed[0]} of a factual Belief`
  if (changed.includes("scope")) return "Dream cannot change a scope"
  const sources = new Set(draft.basis.source_refs.map(sourceKey))
  const premises = new Set(draft.basis.premise_refs.map(beliefKey))
  const keepsEvidence =
    prior.basis.source_refs.every(ref => sources.has(sourceKey(ref))) &&
    prior.basis.premise_refs.every(ref => premises.has(beliefKey(ref)))
  return keepsEvidence ? null : "Dream cannot drop earlier evidence"
}

const sourceKey = ({ source_id, locator = "" }: SourceRef) => `${source_id} ${locator}`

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
  // Returning an earlier commit needs the labels of every revision it wrote. Sharing a workspace is not enough.
  commit(batch: MutationBatch, authorization: AuthorizationContext): Promise<MutationResult>
  // Settles an uncertain write without resubmitting it, under the same rule.
  findCommit(operationId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Commit>>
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
