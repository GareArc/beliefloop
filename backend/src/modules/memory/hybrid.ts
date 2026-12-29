import { z } from "zod"
import {
  beliefKey,
  BeliefRef,
  type CallScope,
  type CapabilityDescriptor,
  type CommitFeed,
  type EmbeddingModel,
  type JsonValue,
  OperationError,
  OperationErrorCode,
  type ProjectionProgress,
  type ProjectionReadResult,
  ProjectionStatus,
  SEARCH_LIMIT,
  SearchQuery,
} from "@beliefloop/contracts"
import { sameSpace, toEncoders } from "./documents"
import { follows } from "./sync"
import { type Fused, fuseRanks, inOrder, type Ranked } from "./fusion"
import { type Encoders, type IndexView, LEXICAL_THRESHOLD, type Neighbor, type ProjectionStore, type Scored, type SearchProjection, type StoredIndex } from "./ports"

export const HYBRID = "memory.hybrid"
// Candidates each channel offers before fusion, and how many fused candidates seed the neighbor channel.
const POOL = 2
const NEIGHBOR_SEEDS = 5
const CANDIDATES_ONLY = "Candidates only: lexical, cosine and reference proximity are not evidence. Read the exact Beliefs."

export type HybridPorts = {
  store: ProjectionStore
  // The chosen model. Queries use it only against a generation of its own space.
  encoder: EmbeddingModel | Encoders
  // Encoders of earlier spaces that may still answer queries against their own generation during a rebuild.
  priorEncoders?: EmbeddingModel[]
  feed: Pick<CommitFeed, "read">
}

type Served = { index: StoredIndex; encoder: EmbeddingModel | null; progress: ProjectionProgress; notes: string[] }
// Why nothing can be served, with the progress to report.
type Unserved = { progress: ProjectionProgress; reason: string }

export const NeighborsInput = z.strictObject({
  ref: BeliefRef,
  limit: z.int().min(1).max(SEARCH_LIMIT.max).default(SEARCH_LIMIT.default),
  include_retired: z.boolean().default(false),
})

export const NEIGHBORS_CAPABILITY: CapabilityDescriptor = {
  name: "memory.neighbors",
  description:
    "Beliefs whose basis cites the given Belief, that it cites, or that cite the same capture. " +
    "Proximity only, not evidence.",
  input_schema: z.toJSONSchema(NeighborsInput, { io: "input" }) as CapabilityDescriptor["input_schema"],
}

// The two retrieval channels of this projection, each on its own. Same input as search, same index and encoder.
export const SEMANTIC = "memory.semantic_search"
export const LEXICAL = "memory.lexical_search"
const searchSchema = z.toJSONSchema(SearchQuery, { io: "input" }) as CapabilityDescriptor["input_schema"]
const CHANNEL_RESULT =
  "Returns at most `limit` exact Beliefs (belief_id) of the current index, best first, with the " +
  "index checkpoint they were read at, coverage and limitations. native_context.hits holds each hit's rank and score. " +
  "Scores rank candidates within this one call only; they are not probabilities, not comparable across tools or " +
  "queries, and not evidence. Read each Belief with get and its cited source with readSource before relying on it. " +
  "Retired Beliefs are excluded unless include_retired is true. `scope`, if given, is appended to the text. " +
  "status not_ready with no hits means the channel could not answer; nothing else is searched in its place."

export const SEMANTIC_CAPABILITY: CapabilityDescriptor = {
  name: SEMANTIC,
  description:
    "Meaning-based search over Belief claims: embeds the text with the index's own embedding model and ranks every " +
    "indexed Belief by cosine similarity. Use it for paraphrases, other wording or other languages, and when the exact " +
    "terms are unknown. It ranks by topic and misses exact identifiers that lexical search finds, and it may cost an " +
    "embedding call charged to the caller's scope. " +
    CHANNEL_RESULT,
  input_schema: searchSchema,
}

export const LEXICAL_CAPABILITY: CapabilityDescriptor = {
  name: LEXICAL,
  description:
    "Spelling-based search over Belief text: ranks indexed Beliefs by trigram word similarity (pg_trgm) to the text and " +
    `keeps only those with a similarity of at least ${LEXICAL_THRESHOLD}. Use it for exact names: identifiers, ` +
    "functions, settings, error messages, file or product names. It does not embed, costs no model call and finds no " +
    "paraphrase. " +
    CHANNEL_RESULT,
  input_schema: searchSchema,
}

// The one real projection: lexical (pg_trgm), exact cosine (pgvector) and reference neighbors of the active generation,
// fused by rank.
export function createHybridProjection(ports: HybridPorts) {
  const { store, feed } = ports
  const encoders = toEncoders(ports.encoder, ports.priorEncoders)

  // The active generation and the encoder that may query it, or a progress that says why nothing can be served.
  async function serve(): Promise<Served | Unserved> {
    const indexes = await store.indexes()
    const index = indexes.find(candidate => candidate.active)
    if (!index || index.checkpoint === null) return { progress: notReady(0), reason: "No active index generation" }
    // An index that does not follow the Commit Log belongs to another Core state. Its hits and its checkpoint would both mislead.
    if (!(await follows(feed, store, index))) {
      const reason = `The index was built through commit ${index.checkpoint}, which this Belief Space does not hold. Sync rebuilds it`
      return { progress: notReady(index.checkpoint), reason }
    }
    const progress = (status: ProjectionStatus) => ({ projection: HYBRID, checkpoint: index.checkpoint!, status })
    const encoder = await encoders.now()
    if (sameSpace(index.space, encoder.space)) return { index, encoder, progress: progress(ProjectionStatus.Ready), notes: [] }
    const prior = await encoders.forSpace(index.space)
    const building = indexes.some(candidate => !candidate.active && sameSpace(candidate.space, encoder.space))
    const rebuild = building ? "A generation for the configured space is being built." : "No generation for the configured space exists yet."
    if (prior) {
      const note = `Serving the earlier vector space ${describeSpace(index)} with its own encoder. ${rebuild}`
      return { index, encoder: prior, progress: progress(ProjectionStatus.Ready), notes: [note] }
    }
    const note = `No cosine channel: the index holds vectors of ${describeSpace(index)}, not of the configured encoder. ${rebuild}`
    return { index, encoder: null, progress: progress(ProjectionStatus.Partial), notes: [note] }
  }

  async function lagNote(checkpoint: number): Promise<string[]> {
    const later = await feed.read({ after: checkpoint, limit: 1 })
    return later.length > 0 ? [`The Belief Space has commits after ${checkpoint} that this index does not cover yet.`] : []
  }

  async function embedQuery(text: string, served: Served, scope: CallScope) {
    if (!served.encoder) return { vector: null, notes: [] }
    try {
      const { vectors } = await served.encoder.embed([text], scope)
      return { vector: vectors[0]!, notes: [] }
    } catch (error) {
      // A pause has to reach whoever pays for the run, or it would go on with half of its search.
      if (!(error instanceof OperationError) || error.code === OperationErrorCode.Cancelled || error.code === OperationErrorCode.Paused) throw error
      return { vector: null, notes: [`No cosine channel: the query could not be embedded (${error.code}).`] }
    }
  }

  async function search(query: SearchQuery, scope: CallScope): Promise<ProjectionReadResult> {
    const text = query.scope ? `${query.text}\n${query.scope}` : query.text
    // A cutover between the embedding and the read would leave a vector of another space. Then read again once.
    for (let attempt = 0; ; attempt++) {
      const served = await serve()
      if (!("index" in served)) return unavailable(served.progress, served.reason)
      const { vector, notes } = await embedQuery(text, served, scope)
      const limits = { limit: Math.min(query.limit * POOL, SEARCH_LIMIT.max), includeRetired: query.include_retired }
      const view = await store.view({ indexId: served.index.id, text, vector, ...limits, seedsFor: seedsOf })
      if (!view) {
        if (attempt === 0) continue
        return unavailable(served.progress, "The active generation changed during the read")
      }
      const degraded = notes.length > 0 && served.progress.status === ProjectionStatus.Ready
      // Sync can advance this generation while the query is being embedded.
      const progress = {
        ...served.progress,
        checkpoint: view.index.checkpoint!,
        status: degraded ? ProjectionStatus.Partial : served.progress.status,
      }
      const neighbors = rankNeighbors(view)
      const fused = fuseRanks([inOrder(refsOf(view.lexical)), inOrder(refsOf(view.semantic)), neighbors]).slice(0, query.limit)
      return {
        ...progress,
        coverage: coverageOf(view.index, query.include_retired),
        limitations: [...served.notes, ...notes, ...(await lagNote(progress.checkpoint)), CANDIDATES_ONLY],
        hits: fused.map(({ ref }) => ref),
        native_context: nativeContext(view, neighbors, fused, vector !== null),
      }
    }
  }

  // One channel on its own, over the same active generation and in one snapshot with its checkpoint. No neighbors.
  async function channel(name: typeof SEMANTIC | typeof LEXICAL, input: JsonValue, scope: CallScope): Promise<ProjectionReadResult> {
    const parsed = SearchQuery.safeParse(input)
    if (!parsed.success) throw new OperationError(OperationErrorCode.InvalidInput, z.prettifyError(parsed.error))
    const query = parsed.data
    const text = query.scope ? `${query.text}\n${query.scope}` : query.text
    const semantic = name === SEMANTIC
    for (let attempt = 0; ; attempt++) {
      const served = await serve()
      if (!("index" in served)) return unavailable(served.progress, served.reason)
      let vector: number[] | null = null
      if (semantic) {
        if (!served.encoder) return refused(served, served.notes)
        const embedded = await embedQuery(text, served, scope)
        if (!embedded.vector) return refused(served, embedded.notes)
        vector = embedded.vector
      }
      const limits = { limit: query.limit, includeRetired: query.include_retired }
      const view = await store.view({ indexId: served.index.id, text, vector, lexical: !semantic, ...limits, seedsFor: () => [] })
      if (!view) {
        if (attempt === 0) continue
        return unavailable(served.progress, "The active generation changed during the read")
      }
      const checkpoint = view.index.checkpoint!
      const hits = semantic ? view.semantic : view.lexical
      const scored = hits.map(({ ref, score }, index) => ({ ref: beliefKey(ref), rank: index + 1, score }))
      return {
        projection: HYBRID,
        checkpoint,
        // Lexical search needs no encoder, so a generation of another space serves it in full.
        status: ProjectionStatus.Ready,
        coverage: coverageOf(view.index, query.include_retired),
        limitations: [...(semantic ? served.notes : []), ...(await lagNote(checkpoint)), CANDIDATES_ONLY],
        hits: hits.map(({ ref }) => ref),
        native_context: {
          index: view.index.id,
          channel: name,
          measure: semantic ? `cosine similarity, ${describeSpace(view.index)}` : "pg_trgm word_similarity",
          hits: scored,
        },
      }
    }
  }

  async function neighbors(input: JsonValue): Promise<ProjectionReadResult> {
    const parsed = NeighborsInput.safeParse(input)
    if (!parsed.success) throw new OperationError(OperationErrorCode.InvalidInput, z.prettifyError(parsed.error))
    const { ref, limit, include_retired } = parsed.data
    const served = await serve()
    if (!("index" in served)) return unavailable(served.progress, served.reason)
    const view = await store.neighbors(served.index.id, [ref], { limit, includeRetired: include_retired })
    if (!view) return unavailable(served.progress, "The active generation changed during the read")
    const found = view.neighbors.slice(0, limit)
    const checkpoint = view.index.checkpoint!
    return {
      ...served.progress,
      checkpoint,
      coverage: coverageOf(view.index, include_retired),
      limitations: [
        ...(view.matched ? [] : [`${beliefKey(ref)} was not indexed at commit ${checkpoint}.`]),
        ...(await lagNote(checkpoint)),
        CANDIDATES_ONLY,
      ],
      hits: found.map(neighbor => neighbor.ref),
      native_context: { index: view.index.id, neighbors: found.map(describeNeighbor) },
    }
  }

  const projection: SearchProjection = {
    name: HYBRID,
    async progress() {
      const served = await serve()
      return served.progress
    },
    search,
  }
  return {
    projection,
    neighbors,
    semantic: (input: JsonValue, scope: CallScope) => channel(SEMANTIC, input, scope),
    lexical: (input: JsonValue, scope: CallScope) => channel(LEXICAL, input, scope),
  }
}

export type HybridProjection = ReturnType<typeof createHybridProjection>

const refsOf = (list: { ref: BeliefRef }[]) => list.map(({ ref }) => ref)

// The best fused lexical and cosine candidates, whose references the neighbor channel follows.
export function seedsOf(lexical: Scored[], semantic: Scored[]) {
  return fuseRanks([inOrder(refsOf(lexical)), inOrder(refsOf(semantic))])
    .slice(0, NEIGHBOR_SEEDS)
    .map(({ ref }) => ref)
}

// A neighbor ranks just below the candidate it was reached from, so proximity alone never lifts it above that
// candidate. Neighbors of one candidate keep the store's order: premises first, then dependents, then shared captures.
function rankNeighbors({ lexical, semantic, neighbors }: IndexView): (Ranked & { neighbor: Neighbor })[] {
  const seeds = seedsOf(lexical, semantic).map(ref => beliefKey(ref))
  const seen = new Map<string, number>()
  return neighbors.map(neighbor => {
    const via = beliefKey(neighbor.via)
    const offset = (seen.get(via) ?? 0) + 1
    seen.set(via, offset)
    return { ref: neighbor.ref, rank: seeds.indexOf(via) + 1 + offset, neighbor }
  })
}

const notReady = (checkpoint: number): ProjectionProgress => ({
  projection: HYBRID,
  checkpoint,
  status: ProjectionStatus.NotReady,
})

// The semantic channel cannot answer for this generation: no hits, and no lexical or other scan in its place.
function refused({ index, progress }: Served, notes: string[]): ProjectionReadResult {
  return { ...progress, checkpoint: index.checkpoint!, status: ProjectionStatus.NotReady, coverage: "Nothing", limitations: notes, hits: [] }
}

// Unavailable stays unavailable: no hits and no other scan in its place.
function unavailable(progress: ProjectionProgress, reason: string): ProjectionReadResult {
  return { ...progress, status: ProjectionStatus.NotReady, coverage: "Nothing", limitations: [`${reason}.`], hits: [] }
}

const coverageOf = (index: StoredIndex, includeRetired: boolean) =>
  `Every Belief committed through ${index.checkpoint}, ${includeRetired ? "retired ones included" : "retired ones excluded"}`

const describeSpace = ({ id, space }: StoredIndex) => `${space.model} (${id})`

const describeNeighbor = ({ ref, via, relation }: Neighbor) => ({ ref: beliefKey(ref), via: beliefKey(via), relation })

function nativeContext(view: IndexView, neighbors: (Ranked & { neighbor: Neighbor })[], fused: Fused[], embedded: boolean) {
  const scored = (list: Scored[]) => list.map(({ ref, score }, index) => ({ ref: beliefKey(ref), rank: index + 1, score }))
  return {
    index: view.index.id,
    space: { model: view.index.space.model, modelRevision: view.index.space.modelRevision, dimensions: view.index.space.dimensions },
    fusion: "reciprocal rank, k=60",
    channels: {
      lexical: { measure: "pg_trgm word_similarity", hits: scored(view.lexical) },
      semantic: embedded ? { measure: "cosine similarity", hits: scored(view.semantic) } : null,
      neighbors: {
        measure: "basis references of the best lexical and cosine candidates",
        hits: neighbors.map(({ neighbor, rank }) => ({ ...describeNeighbor(neighbor), rank })),
      },
    },
    fused: fused.map(({ ref, score, ranks }) => ({
      ref: beliefKey(ref),
      score,
      ranks: { lexical: ranks[0] ?? null, semantic: ranks[1] ?? null, neighbors: ranks[2] ?? null },
    })),
  }
}
