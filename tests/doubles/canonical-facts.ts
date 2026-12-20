import {
  type Belief,
  beliefKey,
  type BeliefRef,
  type CanonicalReader,
  type Commit,
  type CommitFeed,
  type Id,
  type LifecycleManager,
  type ReadOutcome,
  ReadStatus,
  type Review,
  type ReviewDesk,
  type ReviewReply,
  type Source,
} from "../../contracts"

const found = <T>(value: T | undefined): ReadOutcome<T> =>
  value === undefined ? { status: ReadStatus.NotFound } : { status: ReadStatus.Ok, value }

export type Facts = {
  beliefs: Pick<CanonicalReader, "get">
  sources: { findSource(sourceId: Id): Promise<ReadOutcome<Source>> }
  log: Pick<LifecycleManager, "findCommit"> & { findCommitOf(ref: BeliefRef): Promise<ReadOutcome<Commit>> }
}

// SIMULATED. Answers exact lookups from a simulated core.
export function simulatedFacts(core: LifecycleManager & CanonicalReader & CommitFeed): Facts {
  return {
    beliefs: core,
    sources: {
      async findSource(sourceId) {
        const read = await core.readSource({ source_id: sourceId }, { maxBytes: 0 })
        return found(read.status === ReadStatus.Ok ? read.value.source : undefined)
      },
    },
    log: {
      findCommit: operationId => core.findCommit(operationId),
      async findCommitOf(ref) {
        const entries = await core.read({ after: 0, limit: Number.MAX_SAFE_INTEGER })
        return found(entries.find(({ commit }) => commit.changes.some(({ after }) => beliefKey(after) === beliefKey(ref)))?.commit)
      },
    },
  }
}

// Damages what other facts answer, real or simulated. `lost` holds the IDs of records to withhold, with a Belief written
// as B-1@2. `altered` replaces a revision with one that Lifecycle would never have admitted.
export class DamagedFacts implements Facts {
  readonly lost = new Set<string>()
  readonly altered = new Map<string, Belief>()

  constructor(private readonly facts: Facts) {}

  readonly beliefs: Facts["beliefs"] = {
    get: async ref => {
      const read = this.kept(beliefKey(ref), await this.facts.beliefs.get(ref))
      const belief = this.altered.get(beliefKey(ref))
      return belief && read.status === ReadStatus.Ok ? found({ ...read.value, belief }) : read
    },
  }
  readonly sources: Facts["sources"] = {
    findSource: async sourceId => this.kept(sourceId, await this.facts.sources.findSource(sourceId)),
  }
  readonly log: Facts["log"] = {
    findCommit: async operationId => this.kept(operationId, await this.facts.log.findCommit(operationId)),
    findCommitOf: async ref => {
      const read = await this.facts.log.findCommitOf(ref)
      return read.status === ReadStatus.Ok ? this.kept(read.value.operation_id, read) : read
    },
  }

  private kept<T>(id: string, read: ReadOutcome<T>): ReadOutcome<T> {
    return this.lost.has(id) ? found<T>(undefined) : read
  }
}

// SIMULATED. Adds replies to the Reviews of a desk, which the real desk will do itself.
export class SimulatedReplies implements Pick<ReviewDesk, "get" | "findByOperation"> {
  readonly lost = new Set<Id>()
  private readonly replies = new Map<Id, ReviewReply>()

  constructor(private readonly desk: Pick<ReviewDesk, "get" | "findByOperation">) {}

  reply(reviewId: Id, reply: ReviewReply): void {
    this.replies.set(reviewId, reply)
  }

  async get(reviewId: Id): Promise<ReadOutcome<Review>> {
    const read = await this.desk.get(reviewId)
    return found(read.status === ReadStatus.Ok && !this.lost.has(reviewId) ? this.answered(read.value) : undefined)
  }

  async findByOperation(operationId: Id): Promise<ReadOutcome<Review[]>> {
    const read = await this.desk.findByOperation(operationId)
    if (read.status !== ReadStatus.Ok) return read
    return found(read.value.filter(({ id }) => !this.lost.has(id)).map(review => this.answered(review)))
  }

  private answered(review: Review): Review {
    const reply = this.replies.get(review.id)
    return reply ? { ...review, state: reply.admitted ? "answered" : "open", replies: [reply] } : review
  }
}
