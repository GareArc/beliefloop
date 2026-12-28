import { createHash } from "node:crypto"
import {
  type ActorContext,
  type Belief,
  type BeliefDraft,
  BeliefKind,
  type BeliefRef,
  BeliefState,
  type CanonicalReader,
  type Commit,
  type CommitFeed,
  type CommitFeedEntry,
  findForbiddenWrite,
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
  refOf,
  type SourceRead,
  type SourceRef,
  type Watermark,
} from "@beliefloop/contracts"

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
  private sources = new Map<Id, PreparedSource>()
  private readonly beliefs = new Map<Id, Belief>()
  private readonly operations = new Map<Id, { request: string; commit: Commit }>()
  private readonly log: CommitFeedEntry[] = []
  private issued = 0

  async commit(input: MutationBatch, context: ActorContext): Promise<MutationResult> {
    const parsed = MutationBatch.safeParse(input)
    if (!parsed.success) {
      const issues = parsed.error.issues.map(({ path, message }) => ({
        path: path.map(key => (typeof key === "number" ? key : String(key))),
        message,
      }))
      return { status: MutationStatus.Invalid, issues }
    }
    try {
      return { status: MutationStatus.Committed, commit: this.apply(parsed.data, context) }
    } catch (error) {
      if (error instanceof Rejection) return error.result
      throw error
    }
  }

  async findCommit(operationId: Id): Promise<ReadOutcome<Commit>> {
    const commit = this.operations.get(operationId)?.commit
    return commit ? { status: ReadStatus.Ok, value: commit } : { status: ReadStatus.NotFound }
  }

  async get(ref: BeliefRef): Promise<ReadOutcome<Belief>> {
    const belief = this.beliefs.get(ref.belief_id)
    return belief ? { status: ReadStatus.Ok, value: belief } : { status: ReadStatus.NotFound }
  }

  async readSource(ref: SourceRef, options: { maxBytes?: number } = {}): Promise<ReadOutcome<SourceRead>> {
    const stored = this.sources.get(ref.source_id)
    const located = stored && locate(stored, ref)
    if (!located) return { status: ReadStatus.NotFound }
    const bytes = located.slice(0, options.maxBytes ?? located.length)
    return {
      status: ReadStatus.Ok,
      value: { ref, source: stored.source, bytes, complete: bytes.length === located.length },
    }
  }

  async read({ after, limit }: { after: Watermark; limit: number }): Promise<CommitFeedEntry[]> {
    return this.log.slice(after, after + limit)
  }

  async snapshot(): Promise<{ watermark: Watermark; beliefs: Belief[] }> {
    return { watermark: this.log.length, beliefs: [...this.beliefs.values()] }
  }

  private apply(batch: MutationBatch, { actor }: ActorContext): Commit {
    if (batch.actor.kind !== actor.kind || batch.actor.id !== actor.id) throw forbidden("batch actor is not the caller")

    const request = canonicalRequest(batch)
    const earlier = this.operations.get(batch.operation_id)
    if (earlier?.request === request) return earlier.commit
    if (earlier) throw new Rejection({ status: MutationStatus.IdempotencyMismatch, operation_id: batch.operation_id })

    const problem = findForbiddenWrite(batch)
    if (problem) throw forbidden(problem)
    const sources = new Map(this.sources)
    for (const [index, { source, bytes }] of (batch.sources ?? []).entries()) {
      if (sources.has(source.id)) throw invalid("snapshot ID already exists", "sources", index)
      if (contentHash(bytes) !== source.content_hash) throw invalid("hash does not match the bytes", "sources", index)
      sources.set(source.id, { source, bytes: new Uint8Array(bytes) })
    }

    this.checkTargets(batch)
    const ids = batch.mutations.map(({ type }) => (type === MutationType.Create ? this.nextBeliefId() : null))
    const watermark = this.log.length + 1
    const beliefs = batch.mutations.map((mutation, index): Belief => {
      if (mutation.type === MutationType.Retire) {
        const { reason, replacement } = mutation
        const replaced_by = replacement && ("ref" in replacement ? replacement.ref : { belief_id: ids[replacement.mutationIndex]! })
        const retirement = { at: this.now(), watermark, reason, ...(replaced_by && { replaced_by }) }
        return { ...this.beliefs.get(mutation.target.belief_id)!, state: BeliefState.Retired, retirement }
      }
      this.checkBasis(mutation.draft, index, sources)
      return { id: ids[index]!, ...mutation.draft, state: BeliefState.Active, created_at: this.now(), created_watermark: watermark }
    })
    const changes = beliefs.map((belief, index) => ({ type: batch.mutations[index]!.type, belief: refOf(belief) }))
    const { operation_id, causes } = batch
    const commit = { operation_id, watermark, actor, causes, changes }

    this.sources = sources
    for (const belief of beliefs) this.beliefs.set(belief.id, belief)
    this.operations.set(operation_id, { request, commit })
    this.log.push({ commit, beliefs })
    return commit
  }

  private checkTargets(batch: MutationBatch): void {
    const retired = new Map<Id, BeliefRef>()
    const read = (ref: BeliefRef, ...path: (string | number)[]) => {
      const belief = this.beliefs.get(ref.belief_id)
      if (!belief) throw invalid("does not exist", ...path)
      if (belief.state === BeliefState.Retired) retired.set(ref.belief_id, ref)
      return belief
    }
    for (const [index, mutation] of batch.mutations.entries()) {
      if (mutation.type === MutationType.Create) continue
      const { target, replacement } = mutation
      const { kind } = read(target, "mutations", index, "target")
      if (!replacement) continue
      const creating = "ref" in replacement ? undefined : batch.mutations[replacement.mutationIndex]
      const draft = creating?.type === MutationType.Create ? creating.draft : undefined
      const by = "ref" in replacement ? read(replacement.ref, "mutations", index, "replacement").kind : draft?.kind
      if (by === BeliefKind.Inferred && kind !== BeliefKind.Inferred) throw invalid("an inference cannot replace evidence", "mutations", index, "replacement")
    }
    if (retired.size > 0) throw new Rejection({ status: MutationStatus.Conflict, retired: [...retired.values()] })
  }

  private checkBasis({ basis }: BeliefDraft, index: number, sources: Map<Id, PreparedSource>): void {
    const path = ["mutations", index, "draft", "basis"]
    for (const ref of basis.source_refs) {
      const stored = sources.get(ref.source_id)
      if (!stored) throw invalid(`source ${ref.source_id} does not exist`, ...path, "source_refs")
      if (!locate(stored, ref)) throw invalid("locator is outside the capture", ...path, "source_refs")
    }
    for (const ref of basis.premise_refs) {
      if (!this.beliefs.has(ref.belief_id)) {
        throw invalid(`premise ${ref.belief_id} does not exist`, ...path, "premise_refs")
      }
    }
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

function locate({ source, bytes }: PreparedSource, ref: SourceRef): Uint8Array | null {
  if (ref.locator === undefined) return bytes
  const range = parseLocator(ref.locator)
  if (!range || !source.media_type.startsWith("text/")) return null
  const ends = [...bytes.entries()].filter(([, byte]) => byte === LINE_FEED).map(([index]) => index)
  if (bytes.length > (ends.at(-1) ?? -1) + 1) ends.push(bytes.length)
  if (range.end > ends.length) return null
  const start = range.start === 1 ? 0 : ends[range.start - 2]! + 1
  return bytes.slice(start, ends[range.end - 1])
}
