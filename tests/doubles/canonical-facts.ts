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

// SIMULATED. Answers exact lookups from a core. `lost` holds the IDs of records to withhold, with a Belief written as
// B-1@2. `altered` replaces a revision with one that Lifecycle would never have admitted.
export class SimulatedFacts {
  readonly lost = new Set<string>()
  readonly altered = new Map<string, Belief>()

  constructor(private readonly core: LifecycleManager & CanonicalReader & CommitFeed) {}

  async get(ref: BeliefRef) {
    if (this.lost.has(beliefKey(ref))) return found<never>(undefined)
    const read = await this.core.get(ref)
    const belief = this.altered.get(beliefKey(ref))
    return belief && read.status === ReadStatus.Ok ? found({ ...read.value, belief }) : read
  }

  async findCommit(operationId: Id): Promise<ReadOutcome<Commit>> {
    return this.lost.has(operationId) ? found<Commit>(undefined) : this.core.findCommit(operationId)
  }

  async findCommitOf(ref: BeliefRef): Promise<ReadOutcome<Commit>> {
    const entries = await this.core.read({ after: 0, limit: Number.MAX_SAFE_INTEGER })
    const entry = entries.find(({ commit }) => commit.changes.some(({ after }) => beliefKey(after) === beliefKey(ref)))
    return found(entry && !this.lost.has(entry.commit.operation_id) ? entry.commit : undefined)
  }

  async findSource(sourceId: Id): Promise<ReadOutcome<Source>> {
    const read = await this.core.readSource({ source_id: sourceId }, { maxBytes: 0 })
    return found(read.status === ReadStatus.Ok && !this.lost.has(sourceId) ? read.value.source : undefined)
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
