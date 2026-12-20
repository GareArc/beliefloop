import {
  beliefKey,
  type BeliefRef,
  BeliefState,
  canAccess,
  type CanonicalReader,
  type CognitiveRead,
  type CommitFeed,
  type CommittedRevision,
  type Id,
  ProjectionStatus,
  type ReadContext,
  type ReadOutcome,
  ReadStatus,
  SearchQuery,
  type SearchQueryInput,
  type SearchResult,
  type SourceRef,
  type Watermark,
} from "../../contracts"

const PROJECTION = "simulated-term-overlap"

// SIMULATED. Ranks by shared words, so it shows wiring and freshness, not retrieval quality.
// `holdAt` freezes its checkpoint to imitate a lagging index.
export class SimulatedRead implements CognitiveRead {
  private held: Watermark | null = null

  constructor(private readonly core: CanonicalReader & CommitFeed) {}

  holdAt(checkpoint: Watermark | null): void {
    this.held = checkpoint
  }

  async search(input: SearchQueryInput, context: ReadContext): Promise<ReadOutcome<SearchResult>> {
    const query = SearchQuery.parse(input)
    const { authorization, minWatermark } = context
    const { checkpoint, heads } = await this.indexed(authorization.workspaceId)
    if (checkpoint < minWatermark) return { status: ReadStatus.Behind, required: minWatermark, checkpoint }

    const wanted = words(`${query.text} ${query.scope ?? ""}`)
    const hits = heads
      .filter(({ access_labels }) => canAccess(authorization, access_labels))
      .filter(({ belief }) => query.include_retired || belief.state !== BeliefState.Retired)
      .map(({ belief }) => {
        const found = words(`${belief.subject} ${belief.aspect} ${belief.claim} ${belief.scope}`)
        const score = [...wanted].filter(word => found.has(word)).length
        return { ref: { belief_id: belief.id, revision: belief.revision }, score }
      })
      .filter(candidate => candidate.score > 0)
      .sort((a, b) => b.score - a.score || beliefKey(a.ref).localeCompare(beliefKey(b.ref)))
      .slice(0, query.limit)
      .map(candidate => candidate.ref)

    const contribution = {
      projection: PROJECTION,
      checkpoint,
      status: ProjectionStatus.Ready,
      coverage: `Every head as of commit ${checkpoint}`,
      limitations: ["Simulated: matches exact words only"],
      hits,
    }
    return { status: ReadStatus.Ok, value: { hits, contributions: [contribution] } }
  }

  get(ref: BeliefRef, { authorization }: ReadContext) {
    return this.core.get(ref, authorization)
  }

  readSource(ref: SourceRef, { authorization }: ReadContext, options?: { maxBytes?: number }) {
    return this.core.readSource(ref, authorization, options)
  }

  async listCapabilities() {
    return []
  }

  async invoke() {
    return { status: ReadStatus.NotFound }
  }

  private async indexed(workspaceId: Id): Promise<{ checkpoint: Watermark; heads: CommittedRevision[] }> {
    const entries = await this.core.read({ workspaceId, after: 0, limit: this.held ?? Number.MAX_SAFE_INTEGER })
    const heads = new Map<Id, CommittedRevision>()
    for (const revision of entries.flatMap(entry => entry.revisions)) heads.set(revision.belief.id, revision)
    return { checkpoint: entries.at(-1)?.commit.watermark ?? 0, heads: [...heads.values()] }
  }
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}
