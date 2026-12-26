import type {
  ActorKind,
  Belief,
  BeliefKind,
  BeliefRead,
  BeliefRef,
  BeliefState,
  Commit,
  CommitFeed,
  CommitFeedEntry,
  Id,
  PreparedSource,
  ReadOutcome,
  Source,
  SourceRef,
  Timestamp,
  Watermark,
} from "../../../contracts"
import type { RankedQuery, RankedRows } from "../../shared/ranked"

export interface BeliefStore {
  // Returns the exact revision, and reports the current head without substituting it.
  get(ref: BeliefRef): Promise<ReadOutcome<BeliefRead>>
}

export interface SourceStore {
  findSource(sourceId: Id): Promise<ReadOutcome<Source>>
  findCapture(sourceId: Id): Promise<ReadOutcome<PreparedSource>>
}

// `requestFingerprint` says whether a retry is the same request. The store only keeps it. `states[i]` is the state of
// `commit.changes[i].after` in the word that was stored, which can be one from before version 0.6.
export type RecordedOperation = { commit: Commit; requestFingerprint: string; states: string[] }

export interface CommitLog extends CommitFeed {
  findCommit(operationId: Id): Promise<ReadOutcome<Commit>>
  findOperation(operationId: Id): Promise<ReadOutcome<RecordedOperation>>
  findCommitOf(ref: BeliefRef): Promise<ReadOutcome<Commit>>
}

export type WriteTransaction = {
  // The only watermark that `log.append` accepts.
  nextWatermark: Watermark
  beliefs: BeliefStore
  sources: SourceStore & { add(captures: PreparedSource[]): Promise<void> }
  // Writes the commit with its revisions, moves the heads and advances the watermark.
  log: CommitLog & { append(entry: CommitFeedEntry & { requestFingerprint: string }): Promise<void> }
}

export interface UnitOfWork {
  // Runs `work` in one short transaction while no other writer can run. Everything it wrote is kept, or nothing is:
  // it rejects if `work` rejects, if any store call failed, even a caught one, or if one was not awaited.
  // `work` uses only the stores it receives, and never starts another write. Each waiting writer holds a connection of
  // the pool, so asking for a second one inside `work` can block the whole process forever.
  // An `unavailable` rejection may hide a write that happened. Look its operation ID up.
  write<T>(work: (transaction: WriteTransaction) => Promise<T>): Promise<T>
}

export type BeliefQuery = {
  state?: BeliefState
  kind?: BeliefKind
  // Words that the claim, the subject, the aspect or the scope contains. All of them have to occur, in any case.
  text?: string
  // Beliefs of which any revision cites this capture directly.
  sourceId?: Id
  // The same for any of these captures. No Belief matches an empty list.
  sourceIds?: Id[]
  limit: number
  offset: number
}
// For a list that mixes Beliefs with other records. The title of a Belief is its claim, and the subject, the aspect and the
// scope are searched too.
export type BeliefSearch = RankedQuery & {
  state?: BeliefState
  kind?: BeliefKind
  // Only these. No Belief matches an empty list.
  ids?: Id[]
  // The head was recorded at or after `from` and before `to`.
  from?: Timestamp
  to?: Timestamp
  // What another search found for the same text, the best first. The first few that the filters let through match too.
  near?: { ids: Id[]; limit: number }
}
// The title of a capture is its location. The version and, of a text, the content are searched too.
export type SourceSearch = RankedQuery & { from?: Timestamp; to?: Timestamp }
export type BeliefCountsByKind = Record<BeliefKind, number>
// `except` leaves out revisions and `exceptBeliefs` all revisions of a Belief. `limit` counts Beliefs, each with every
// revision that matches.
export type RestingQuery = { except?: BeliefRef[]; exceptBeliefs?: Id[]; limit: number }
// How many Beliefs and how many of their revisions match, whatever `limit` cut off.
export type RestingPage = { revisions: Belief[]; total: { beliefs: number; revisions: number } }
export type BeliefPage = { beliefs: Belief[]; total: number; counts: Record<BeliefState, BeliefCountsByKind> }

// Canonical lists for screens and for maintenance. Everything here reads heads only, except where it says otherwise.
export interface BeliefCatalog {
  // The last recorded first. `counts` ignores `state` and `kind`.
  list(query: BeliefQuery): Promise<BeliefPage>
  search(query: BeliefSearch): Promise<RankedRows>
  searchSources(query: SourceSearch): Promise<RankedRows>
  // Of each of these captures that is a text, a part of the line that holds the most of these words, as it stands there.
  // One without any of them is left out.
  linesOf(sourceIds: Id[], words: string[]): Promise<Map<Id, string>>
  // Every revision of one Belief, the oldest first. Empty if there is none.
  revisionsOf(beliefId: Id): Promise<Belief[]>
  // The heads of all Beliefs of which any revision cites this one directly as a premise, in any revision.
  citing(beliefId: Id): Promise<Belief[]>
  // The revisions that have one of these exact ones as a premise, Belief by Belief. The one of which
  // a match was recorded first stands in front.
  restingOn(refs: BeliefRef[], query: RestingQuery): Promise<RestingPage>
  // The retired Beliefs whose replacement is this one.
  replacedBy(beliefId: Id): Promise<Belief[]>
  // The heads of these Beliefs, in no particular order. One that does not exist is left out.
  headsOf(beliefIds: Id[]): Promise<Belief[]>
  // These exact revisions, in no particular order. One that does not exist is left out.
  exactly(refs: BeliefRef[]): Promise<Belief[]>
  // The metadata of these captures, in no particular order. One that does not exist is left out.
  sourcesOf(sourceIds: Id[]): Promise<Source[]>
  // Each way in which a revision cites this capture directly, once per Belief, with the head of that Belief and the
  // revisions that cite it so, the first one first.
  citationsOf(sourceId: Id): Promise<{ ref: SourceRef; belief: Belief; revisions: number[] }[]>
  // What these operations wrote, in no particular order. One that wrote nothing is left out.
  commitsOf(operationIds: Id[]): Promise<CommitFeedEntry[]>
  // The commits that wrote these exact revisions, each once, in no particular order.
  commitsWriting(refs: BeliefRef[]): Promise<CommitFeedEntry[]>
  // What this role wrote, the last first, and how many operations of it wrote anything.
  commitsBy(kind: ActorKind, limit: number): Promise<{ entries: CommitFeedEntry[]; total: number }>
  // At most `limit` Active Beliefs, chosen at random. Two calls can return the same ones.
  sampleActive(limit: number): Promise<Belief[]>
}
