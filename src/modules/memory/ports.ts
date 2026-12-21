import type {
  BeliefRef,
  BeliefState,
  CallScope,
  Id,
  ProjectionProgress,
  ProjectionReadResult,
  SearchQuery,
  VectorSpace,
  Watermark,
} from "../../../contracts"

// One Belief head as the index holds it. Derived from a canonical revision and never written back.
// `premises` are the exact revisions its basis cites, `sources` the IDs of the captures it cites.
export type IndexedBelief = {
  ref: BeliefRef
  state: BeliefState
  text: string
  premises: BeliefRef[]
  sources: Id[]
}

export type IndexedDocument = IndexedBelief & { vector: number[] }

// One generation of the index, bound to one vector space. `checkpoint` is null until its snapshot is loaded. At most
// one generation is active, and only an active one serves reads.
export type StoredIndex = { id: Id; space: VectorSpace; checkpoint: Watermark | null; active: boolean }

export type Scored = { ref: BeliefRef; score: number }
export type Neighbor = { ref: BeliefRef; via: BeliefRef; relation: NeighborRelation }

export const NeighborRelation = {
  // The neighbor's basis cites the starting Belief.
  CitedBy: "cited_by",
  // The starting Belief's basis cites the neighbor.
  Cites: "cites",
  // Both cite the same capture.
  SharesSource: "shares_source",
} as const
export type NeighborRelation = (typeof NeighborRelation)[keyof typeof NeighborRelation]

export type ChannelLimits = { limit: number; includeRetired: boolean }

// What one search sees of one generation, all from the same database snapshot.
export type IndexView = {
  index: StoredIndex
  lexical: Scored[]
  // Empty unless a query vector was given.
  semantic: Scored[]
  // Neighbors of the candidates that `seedsFor` picked from the two lists above.
  neighbors: Neighbor[]
}

export type ViewQuery = ChannelLimits & {
  indexId: Id
  text: string
  // Of the generation's own space.
  vector: number[] | null
  seedsFor(lexical: Scored[], semantic: Scored[]): BeliefRef[]
}

// Index storage of M3. Every write is one short transaction. No method writes canonical tables.
export interface ProjectionStore {
  indexes(): Promise<StoredIndex[]>
  // Creates the generation unless it exists, loads the snapshot heads and sets its checkpoint, in one transaction.
  // Returns false and changes nothing if the generation already has a checkpoint.
  load(index: Omit<StoredIndex, "checkpoint" | "active">, at: Watermark, documents: IndexedDocument[]): Promise<boolean>
  // Applies the documents and moves the checkpoint from `from` to `to` in one transaction. A document replaces only an
  // older revision of its Belief. Returns false and changes nothing if the checkpoint is no longer `from`.
  apply(indexId: Id, from: Watermark, to: Watermark, documents: IndexedDocument[]): Promise<boolean>
  // Makes this generation the active one and deletes every other, in one transaction.
  activate(indexId: Id): Promise<void>
  drop(indexId: Id): Promise<void>
  // Lexical, cosine and neighbor candidates of one generation, read in one snapshot. Null unless it is the active one.
  view(query: ViewQuery): Promise<IndexView | null>
  // Heads that cite, are cited by or share a capture with `from`, in the given generation.
  // Read progress with the heads. Null if this generation is no longer active.
  neighbors(indexId: Id, from: BeliefRef[], limits: ChannelLimits): Promise<Pick<IndexView, "index" | "neighbors"> | null>
  // Every head of the active generation with its checkpoint, from one snapshot. Without vectors unless asked: they are
  // the stored vectors of the generation's own space, never new embeddings.
  graph(): Promise<{ index: StoredIndex; beliefs: IndexedBelief[] } | null>
  graph(options: { vectors: true }): Promise<{ index: StoredIndex; beliefs: IndexedDocument[] } | null>
}

// A projection that standard search can query. Its result is its own and stays unmodified in the combined result.
export interface SearchProjection {
  readonly name: string
  progress(): Promise<ProjectionProgress>
  search(query: SearchQuery, scope: CallScope): Promise<ProjectionReadResult>
}

// A projection that search reports on but does not wait for, such as cluster membership.
export interface DisclosedProjection {
  readonly name: string
  progress(): Promise<ProjectionProgress>
  // Its contribution to a search over these hits.
  describe(hits: BeliefRef[]): Promise<ProjectionReadResult>
}

// Partitions a weighted undirected graph into communities. The same nodes and edges in the same order give the same
// partition. The application binds Louvain; see src/infrastructure/graph.
export type CommunityDetection = (nodes: string[], edges: { a: string; b: string; weight: number }[]) => Map<string, number>
