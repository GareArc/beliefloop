import { createHash } from "node:crypto"
import {
  type AccessLabel,
  type AuthorizationContext,
  type Belief,
  type BeliefDraft,
  beliefKey,
  type BeliefRef,
  BeliefState,
  type BeliefRead,
  canAccess,
  type CanonicalReader,
  type Commit,
  type CommitFeed,
  type CommitFeedEntry,
  type CommittedRevision,
  findForbiddenWrite,
  findRevisionProblem,
  type Id,
  type LifecycleManager,
  MutationBatch,
  type MutationRejection,
  type MutationResult,
  MutationStatus,
  MutationType,
  parseLocator,
  type PreparedSource,
  type ReadOutcome,
  ReadStatus,
  type SourceRead,
  type SourceRef,
  type Watermark,
} from "../../contracts"

type Workspace = {
  sources: Map<Id, PreparedSource>
  revisions: Map<string, CommittedRevision>
  heads: Map<Id, BeliefRef>
  operations: Map<Id, { request: string; commit: Commit }>
  log: CommitFeedEntry[]
}

class Rejection extends Error {
  constructor(readonly result: MutationRejection) {
    super(result.status)
  }
}

const invalid = (message: string, ...path: (string | number)[]) =>
  new Rejection({ status: MutationStatus.Invalid, issues: [{ path, message }] })
const forbidden = (reason: string) => new Rejection({ status: MutationStatus.Forbidden, reason })

export const contentHash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`

const FIRST_INSTANT = Date.UTC(2026, 0, 1)
const LINE_FEED = 10

// SIMULATED. Keeps M1's stateful rules in memory so that consumers can start without PostgreSQL.
// It proves nothing about locks, rollback or durability.
export class SimulatedCore implements LifecycleManager, CanonicalReader, CommitFeed {
  private readonly workspaces = new Map<Id, Workspace>()
  private issued = 0

  async commit(input: MutationBatch, authorization: AuthorizationContext): Promise<MutationResult> {
    const parsed = MutationBatch.safeParse(input)
    if (!parsed.success) {
      const issues = parsed.error.issues.map(({ path, message }) => ({
        path: path.map(key => (typeof key === "number" ? key : String(key))),
        message,
      }))
      return { status: MutationStatus.Invalid, issues }
    }
    try {
      return { status: MutationStatus.Committed, commit: this.apply(parsed.data, authorization) }
    } catch (error) {
      if (error instanceof Rejection) return error.result
      throw error
    }
  }

  async findCommit(operationId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Commit>> {
    const workspace = this.workspace(authorization.workspaceId)
    const commit = workspace.operations.get(operationId)?.commit
    if (!commit) return { status: ReadStatus.NotFound }
    if (!canRecover(commit, workspace, authorization)) return { status: ReadStatus.Forbidden }
    return { status: ReadStatus.Ok, value: commit }
  }

  async get(ref: BeliefRef, authorization: AuthorizationContext): Promise<ReadOutcome<BeliefRead>> {
    const workspace = this.workspace(authorization.workspaceId)
    const revision = workspace.revisions.get(beliefKey(ref))
    const head = workspace.heads.get(ref.belief_id)
    if (!revision || !head) return { status: ReadStatus.NotFound }
    if (!canAccess(authorization, revision.access_labels)) return { status: ReadStatus.Forbidden }
    return { status: ReadStatus.Ok, value: { ...revision, head } }
  }

  async readSource(
    ref: SourceRef,
    authorization: AuthorizationContext,
    options: { maxBytes?: number } = {},
  ): Promise<ReadOutcome<SourceRead>> {
    const stored = this.workspace(authorization.workspaceId).sources.get(ref.source_id)
    const located = stored && locate(stored, ref)
    if (!located) return { status: ReadStatus.NotFound }
    if (!canAccess(authorization, stored.source.access_labels)) return { status: ReadStatus.Forbidden }
    const bytes = located.slice(0, options.maxBytes ?? located.length)
    return {
      status: ReadStatus.Ok,
      value: { ref, source: stored.source, bytes, complete: bytes.length === located.length },
    }
  }

  async read({ workspaceId, after, limit }: { workspaceId: Id; after: Watermark; limit: number }) {
    return this.workspace(workspaceId).log.slice(after, after + limit)
  }

  async snapshot(workspaceId: Id): Promise<{ watermark: Watermark; heads: CommittedRevision[] }> {
    const { log, heads, revisions } = this.workspace(workspaceId)
    return { watermark: log.length, heads: [...heads.values()].map(ref => revisions.get(beliefKey(ref))!) }
  }

  private apply(batch: MutationBatch, authorization: AuthorizationContext): Commit {
    const { actor } = authorization
    if (batch.actor.kind !== actor.kind || batch.actor.id !== actor.id) throw forbidden("batch actor is not the caller")

    const workspace = this.workspace(authorization.workspaceId)
    const request = canonicalRequest(batch)
    const earlier = workspace.operations.get(batch.operation_id)
    if (earlier) {
      if (!canRecover(earlier.commit, workspace, authorization)) throw forbidden("the earlier commit is restricted")
      if (earlier.request === request) return earlier.commit
      throw new Rejection({ status: MutationStatus.IdempotencyMismatch, operation_id: batch.operation_id })
    }

    const problem = findForbiddenWrite(batch)
    if (problem) throw forbidden(problem)
    const sources = new Map(workspace.sources)
    for (const [index, prepared] of (batch.sources ?? []).entries()) {
      const { source, bytes } = prepared
      if (sources.has(source.id)) throw invalid("snapshot ID already exists", "sources", index)
      if (contentHash(bytes) !== source.content_hash) throw invalid("hash does not match the bytes", "sources", index)
      if (!canAccess(authorization, source.access_labels)) throw forbidden("access label is not granted")
      sources.set(source.id, { source, bytes: bytes.slice() })
    }

    checkTargets(batch, workspace, authorization)
    const revisions = batch.mutations.map((mutation, index): CommittedRevision => {
      if (mutation.type === MutationType.Retire) {
        const prior = workspace.revisions.get(beliefKey(mutation.target))!
        const { id, revision } = prior.belief
        const retired = { state: BeliefState.Retired, retirement_reason: mutation.reason }
        return {
          ...prior,
          belief: { ...prior.belief, ...retired, id, revision: revision + 1, recorded_at: this.now() },
        }
      }
      const labels = resolveBasis(mutation.draft, index, { sources, workspace, authorization })
      if (mutation.type === MutationType.Revise) {
        labels.push(...workspace.revisions.get(beliefKey(mutation.target))!.access_labels)
      }
      const identity =
        mutation.type === MutationType.Revise
          ? { id: mutation.target.belief_id, revision: mutation.target.revision + 1 }
          : { id: this.nextBeliefId(), revision: 1 }
      const belief: Belief = { ...identity, ...mutation.draft, recorded_at: this.now() }
      return { belief, access_labels: [...new Set(labels)].sort() }
    })

    const changes = revisions.map(({ belief }, index) => {
      const mutation = batch.mutations[index]!
      return {
        before: mutation.type === MutationType.Create ? null : mutation.target,
        after: { belief_id: belief.id, revision: belief.revision },
      }
    })
    const { operation_id, root_id, cause_id } = batch
    const commit = { operation_id, watermark: workspace.log.length + 1, actor, root_id, cause_id, changes }

    workspace.sources = sources
    for (const revision of revisions) {
      const ref = { belief_id: revision.belief.id, revision: revision.belief.revision }
      workspace.revisions.set(beliefKey(ref), revision)
      workspace.heads.set(ref.belief_id, ref)
    }
    workspace.operations.set(operation_id, { request, commit })
    workspace.log.push({ commit, revisions })
    return commit
  }

  private workspace(id: Id): Workspace {
    let workspace = this.workspaces.get(id)
    if (!workspace) {
      workspace = { sources: new Map(), revisions: new Map(), heads: new Map(), operations: new Map(), log: [] }
      this.workspaces.set(id, workspace)
    }
    return workspace
  }

  private nextBeliefId(): Id {
    return `simulated-B-${++this.issued}`
  }

  private now(): string {
    return new Date(FIRST_INSTANT + this.issued * 1000).toISOString()
  }
}

function canonicalRequest(batch: MutationBatch): string {
  return JSON.stringify({ ...batch, sources: batch.sources?.map(({ source, bytes }) => [source, contentHash(bytes)]) })
}

function canRecover(commit: Commit, workspace: Workspace, authorization: AuthorizationContext): boolean {
  return commit.changes.every(({ after }) =>
    canAccess(authorization, workspace.revisions.get(beliefKey(after))!.access_labels),
  )
}

function checkTargets(batch: MutationBatch, workspace: Workspace, authorization: AuthorizationContext): void {
  const conflicts: { target: BeliefRef; head: BeliefRef }[] = []
  for (const [index, mutation] of batch.mutations.entries()) {
    if (mutation.type === MutationType.Create) continue
    const { target } = mutation
    const current = workspace.revisions.get(beliefKey(target))
    const head = workspace.heads.get(target.belief_id)
    if (!current || !head) throw invalid("target does not exist", "mutations", index, "target")
    if (!canAccess(authorization, current.access_labels)) throw forbidden("target is restricted")
    if (head.revision !== target.revision) conflicts.push({ target, head })
    else if (mutation.type === MutationType.Revise) {
      const problem = findRevisionProblem(batch.actor.kind, current.belief, mutation.draft)
      if (problem) throw invalid(problem, "mutations", index, "draft")
    } else if (current.belief.state === BeliefState.Retired) {
      throw invalid("target is already retired", "mutations", index, "target")
    }
  }
  if (conflicts.length > 0) throw new Rejection({ status: MutationStatus.Conflict, conflicts })
}

function resolveBasis(
  draft: BeliefDraft,
  index: number,
  scope: { sources: Map<Id, PreparedSource>; workspace: Workspace; authorization: AuthorizationContext },
): AccessLabel[] {
  const path = ["mutations", index, "draft", "basis"]
  const fromSources = draft.basis.source_refs.flatMap(ref => {
    const stored = scope.sources.get(ref.source_id)
    if (!stored) throw invalid(`source ${ref.source_id} does not exist`, ...path, "source_refs")
    if (!canAccess(scope.authorization, stored.source.access_labels)) throw forbidden("source is restricted")
    if (!locate(stored, ref)) throw invalid("locator is outside the capture", ...path, "source_refs")
    return stored.source.access_labels
  })
  const fromPremises = draft.basis.premise_refs.flatMap(ref => {
    const premise = scope.workspace.revisions.get(beliefKey(ref))
    if (!premise) throw invalid(`premise ${beliefKey(ref)} does not exist`, ...path, "premise_refs")
    if (!canAccess(scope.authorization, premise.access_labels)) throw forbidden("premise is restricted")
    return premise.access_labels
  })
  return [...fromSources, ...fromPremises]
}

function locate({ source, bytes }: PreparedSource, ref: SourceRef): Uint8Array | null {
  if (ref.locator === undefined) return bytes
  const range = parseLocator(ref.locator)
  if (!range || !source.media_type.startsWith("text/")) return null
  const ends = [...bytes.entries()].filter(([, byte]) => byte === LINE_FEED).map(([index]) => index)
  if (ends.at(-1) !== bytes.length - 1) ends.push(bytes.length)
  if (range.end > ends.length) return null
  const start = range.start === 1 ? 0 : ends[range.start - 2]! + 1
  return bytes.slice(start, ends[range.end - 1])
}
