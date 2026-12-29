import type {
  BeliefRef,
  BeliefState,
  CallScope,
  EmbeddingModel,
  Id,
  ProjectionProgress,
  ProjectionReadResult,
  SearchQuery,
  VectorSpace,
  Watermark,
} from "@beliefloop/contracts"

// One Belief as the index holds it. Derived from the canonical record and never written back.
// `premises` are the Beliefs its basis cites, `sources` the IDs of the captures it cites.
export type IndexedBelief = {
  ref: BeliefRef
  state: BeliefState
  text: string
  premises: BeliefRef[]
  sources: Id[]
}

// Which model encodes, as it is chosen at the moment of a read or a sync. Vectors of another space cannot be compared, so a new
// choice gets a generation of its own, and the earlier one serves with its own model until that has caught up.
export type Encoders = {
  now(): Promise<Encoder>
  // The model that made the vectors of this space. Null if it cannot be asked any more.
  forSpace(space: VectorSpace): Promise<Encoder | null>
}
// `maxTexts` is how many texts one physical call takes, if there is a limit. With no more at a time, a failed call loses nothing
// that was paid before it.
export type Encoder = EmbeddingModel & { readonly maxTexts?: number }

export type IndexedDocument = IndexedBelief & { vector: number[] }

// What a run of commits did. A retirement changes the state of a document and nothing else.
export type IndexChanges = { created: IndexedDocument[]; retired: Id[] }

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

// The least pg_trgm word similarity that counts as a lexical match. The pg_trgm default for `%` is 0.3.
export const LEXICAL_THRESHOLD = 0.3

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
  // False skips the lexical channel. It runs unless this is false.
  lexical?: boolean
  // Of the generation's own space.
  vector: number[] | null
  seedsFor(lexical: Scored[], semantic: Scored[]): BeliefRef[]
}

// Index storage of M3. Every write is one short transaction. No method writes canonical tables.
export interface ProjectionStore {
  indexes(): Promise<StoredIndex[]>
  // Creates the generation unless it exists, loads the Beliefs of the snapshot and then sets its checkpoint. It takes several
  // transactions, because a large index needs longer than one may last. Without its checkpoint nobody reads or resumes it, and
  // the next switch deletes it. Returns false and changes nothing if the generation already has a checkpoint.
  load(index: Omit<StoredIndex, "checkpoint" | "active">, at: Watermark, documents: IndexedDocument[]): Promise<boolean>
  // Applies the changes and moves the checkpoint from `from` to `to` in one transaction. Returns false and changes nothing
  // if the checkpoint is not at `from`.
  apply(indexId: Id, from: Watermark, to: Watermark, changes: IndexChanges): Promise<boolean>
  // Makes this generation the active one and deletes every other, in one transaction. Returns false and changes nothing if it is
  // gone, because another process has switched to a newer one.
  activate(indexId: Id): Promise<boolean>
  // Whether the generation exists and has no document of one of these Beliefs.
  lacks(indexId: Id, beliefIds: Id[]): Promise<boolean>
  // Deletes a generation that was never loaded completely, and leaves one that was finished meanwhile.
  dropUnfinished(indexId: Id): Promise<void>
  // Lexical, cosine and neighbor candidates of one generation, read in one snapshot. Null unless it is the active one.
  view(query: ViewQuery): Promise<IndexView | null>
  // Beliefs that cite, are cited by or share a capture with `from`, in the given generation.
  // matched means at least one starting Belief was indexed in that snapshot. Null if this generation is no longer active.
  neighbors(indexId: Id, from: BeliefRef[], limits: ChannelLimits): Promise<{ index: StoredIndex; neighbors: Neighbor[]; matched: boolean } | null>
  // Every Belief of the active generation without vectors, with its checkpoint, from one snapshot.
  graph(): Promise<{ index: StoredIndex; beliefs: IndexedBelief[] } | null>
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
