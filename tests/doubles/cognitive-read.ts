import {
  type Belief,
  beliefKey,
  type BeliefRef,
  BeliefState,
  type CanonicalReader,
  type CapabilityDescriptor,
  type CognitiveRead,
  type CommitFeed,
  type Id,
  OperationError,
  OperationErrorCode,
  type ProjectionMonitor,
  type ProjectionProgress,
  type ProjectionReadResult,
  ProjectionStatus,
  SearchQuery,
  type SearchQueryInput,
  type SearchResult,
  type SourceRef,
  type Watermark,
} from "../../contracts"

const PROJECTION = "simulated-term-overlap"
const POLL_MS = 1

// SIMULATED. Ranks by shared words, so it shows wiring and freshness, not retrieval quality.
// `holdAt` freezes its checkpoint to imitate a lagging index. `unavailable` imitates one that cannot answer.
export class SimulatedRead implements CognitiveRead, ProjectionMonitor {
  unavailable = false
  private held: Watermark | null = null

  constructor(private readonly core: CanonicalReader & CommitFeed) {}

  holdAt(checkpoint: Watermark | null): void {
    this.held = checkpoint
  }

  async waitFor(watermark: Watermark, timeoutMs: number, signal?: AbortSignal): Promise<ProjectionProgress[]> {
    const deadline = performance.now() + timeoutMs
    for (;;) {
      signal?.throwIfAborted()
      const { progress } = await this.indexed()
      const reached = progress.status === ProjectionStatus.Ready && progress.checkpoint >= watermark
      if (reached || performance.now() >= deadline) return [progress]
      await Bun.sleep(POLL_MS)
    }
  }

  async search(input: SearchQueryInput): Promise<SearchResult> {
    const query = SearchQuery.parse(input)
    const { progress, heads } = await this.indexed()
    const wanted = words(`${query.text} ${query.scope ?? ""}`)
    const hits = heads
      .filter(belief => query.include_retired || belief.state !== BeliefState.Retired)
      .map(belief => {
        const found = words(`${belief.subject} ${belief.aspect} ${belief.claim} ${belief.scope}`)
        const score = [...wanted].filter(word => found.has(word)).length
        return { ref: { belief_id: belief.id, revision: belief.revision }, score }
      })
      .filter(candidate => candidate.score > 0)
      .sort((a, b) => b.score - a.score || beliefKey(a.ref).localeCompare(beliefKey(b.ref)))
      .slice(0, query.limit)
      .map(candidate => candidate.ref)

    const contribution = {
      ...progress,
      coverage: this.unavailable ? "Nothing: the index cannot answer" : `Every head as of commit ${progress.checkpoint}`,
      limitations: ["Simulated: matches exact words only"],
      hits,
    }
    return { hits, contributions: [contribution] }
  }

  get(ref: BeliefRef) {
    return this.core.get(ref)
  }

  readSource(ref: SourceRef, options?: { maxBytes?: number }) {
    return this.core.readSource(ref, options)
  }

  async listCapabilities(): Promise<CapabilityDescriptor[]> {
    return []
  }

  async invoke(capability: string): Promise<ProjectionReadResult> {
    throw new OperationError(OperationErrorCode.UnsupportedCapability, `There is no capability ${capability}`)
  }

  private async indexed(): Promise<{ progress: ProjectionProgress; heads: Belief[] }> {
    const entries = await this.core.read({ after: 0, limit: this.held ?? Number.MAX_SAFE_INTEGER })
    const checkpoint = entries.at(-1)?.commit.watermark ?? 0
    if (this.unavailable) return { progress: { projection: PROJECTION, checkpoint, status: "not_ready" }, heads: [] }
    const heads = new Map<Id, Belief>()
    for (const belief of entries.flatMap(entry => entry.revisions)) heads.set(belief.id, belief)
    return { progress: { projection: PROJECTION, checkpoint, status: "ready" }, heads: [...heads.values()] }
  }
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}
