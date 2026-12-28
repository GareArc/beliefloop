import {
  type Belief,
  type BeliefRef,
  type CanonicalReader,
  type Commit,
  type CommitFeed,
  type Id,
  type LifecycleManager,
  MutationType,
  type ReadOutcome,
  ReadStatus,
  type Source,
} from "@beliefloop/contracts"

const found = <T>(value: T | undefined): ReadOutcome<T> =>
  value === undefined ? { status: ReadStatus.NotFound } : { status: ReadStatus.Ok, value }

export type Facts = {
  beliefs: Pick<CanonicalReader, "get">
  sources: { findSource(sourceId: Id): Promise<ReadOutcome<Source>> }
  log: Pick<LifecycleManager, "findCommit"> & Record<"findCreation" | "findRetirement", (ref: BeliefRef) => Promise<ReadOutcome<Commit>>>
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
      findCreation: ref => commitThat(core, MutationType.Create, ref),
      findRetirement: ref => commitThat(core, MutationType.Retire, ref),
    },
  }
}

async function commitThat(feed: CommitFeed, type: MutationType, { belief_id }: BeliefRef): Promise<ReadOutcome<Commit>> {
  const entries = await feed.read({ after: 0, limit: Number.MAX_SAFE_INTEGER })
  return found(entries.find(({ commit }) => commit.changes.some(change => change.type === type && change.belief.belief_id === belief_id))?.commit)
}

// Damages what other facts answer, real or simulated. `lost` holds the IDs of records to withhold. `altered` replaces a
// Belief with one that Lifecycle would never have admitted.
export class DamagedFacts implements Facts {
  readonly lost = new Set<string>()
  readonly altered = new Map<string, Belief>()

  constructor(private readonly facts: Facts) {}

  readonly beliefs: Facts["beliefs"] = {
    get: async ref => {
      const read = this.kept(ref.belief_id, await this.facts.beliefs.get(ref))
      const belief = this.altered.get(ref.belief_id)
      return belief && read.status === ReadStatus.Ok ? found(belief) : read
    },
  }
  readonly sources: Facts["sources"] = {
    findSource: async sourceId => this.kept(sourceId, await this.facts.sources.findSource(sourceId)),
  }
  readonly log: Facts["log"] = {
    findCommit: async operationId => this.kept(operationId, await this.facts.log.findCommit(operationId)),
    findCreation: async ref => this.keptCommit(await this.facts.log.findCreation(ref)),
    findRetirement: async ref => this.keptCommit(await this.facts.log.findRetirement(ref)),
  }

  private keptCommit(read: ReadOutcome<Commit>): ReadOutcome<Commit> {
    return read.status === ReadStatus.Ok ? this.kept(read.value.operation_id, read) : read
  }

  private kept<T>(id: string, read: ReadOutcome<T>): ReadOutcome<T> {
    return this.lost.has(id) ? found<T>(undefined) : read
  }
}
