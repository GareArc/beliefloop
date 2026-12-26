import type {
  ActorKind,
  Belief,
  BeliefKind,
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
  // The Belief as it is now, also if it is retired.
  get(ref: BeliefRef): Promise<ReadOutcome<Belief>>
}

export interface SourceStore {
  findSource(sourceId: Id): Promise<ReadOutcome<Source>>
  findCapture(sourceId: Id): Promise<ReadOutcome<PreparedSource>>
}

// `requestFingerprint` says whether a retry is the same request. The store only keeps it.
export type RecordedOperation = { commit: Commit; requestFingerprint: string }

export interface CommitLog extends CommitFeed {
  findCommit(operationId: Id): Promise<ReadOutcome<Commit>>
  findOperation(operationId: Id): Promise<ReadOutcome<RecordedOperation>>
  // The commit that created this Belief, and the one that retired it.
  findCreation(ref: BeliefRef): Promise<ReadOutcome<Commit>>
  findRetirement(ref: BeliefRef): Promise<ReadOutcome<Commit>>
}

export type WriteTransaction = {
  // The only watermark that `log.append` accepts.
  nextWatermark: Watermark
  beliefs: BeliefStore
  sources: SourceStore & { add(captures: PreparedSource[]): Promise<void> }
  // Writes the commit with what it creates and retires, and advances the watermark. It refuses to retire a Belief that is
  // retired already.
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
  // Beliefs that cite this capture directly.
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
  // Created at or after `from` and before `to`.
  from?: Timestamp
  to?: Timestamp
  // What another search found for the same text, the best first. The first few that the filters let through match too.
  near?: { ids: Id[]; limit: number }
}
// The title of a capture is its location. The version and, of a text, the content are searched too.
export type SourceSearch = RankedQuery & { from?: Timestamp; to?: Timestamp }
export type BeliefCountsByKind = Record<BeliefKind, number>
export type RestingQuery = { except?: Id[]; limit: number }
// `total` counts all that match, whatever `limit` cut off.
export type RestingPage = { beliefs: Belief[]; total: number }
export type BeliefPage = { beliefs: Belief[]; total: number; counts: Record<BeliefState, BeliefCountsByKind> }

// Canonical lists for screens and for maintenance. Every Belief is as it is now, retired ones included.
export interface BeliefCatalog {
  // The last created or retired first. `counts` ignores `state` and `kind`.
  list(query: BeliefQuery): Promise<BeliefPage>
  search(query: BeliefSearch): Promise<RankedRows>
  searchSources(query: SourceSearch): Promise<RankedRows>
  // Of each of these captures that is a text, a part of the line that holds the most of these words, as it stands there.
  // One without any of them is left out.
  linesOf(sourceIds: Id[], words: string[]): Promise<Map<Id, string>>
  // These Beliefs, in no particular order. One that does not exist is left out.
  named(beliefIds: Id[]): Promise<Belief[]>
  // All that have this one as a premise, the last created or retired first.
  citing(beliefId: Id): Promise<Belief[]>
  // Those that have one of these as a premise, the first created first.
  restingOn(beliefIds: Id[], query: RestingQuery): Promise<RestingPage>
  // The retired Beliefs whose replacement is this one.
  replacedBy(beliefId: Id): Promise<Belief[]>
  // The metadata of these captures, in no particular order. One that does not exist is left out.
  sourcesOf(sourceIds: Id[]): Promise<Source[]>
  // Each direct citation of this capture, with the Belief that makes it. The last created or retired Belief comes first.
  citationsOf(sourceId: Id): Promise<{ ref: SourceRef; belief: Belief }[]>
  // What these operations wrote, in no particular order. One that wrote nothing is left out.
  commitsOf(operationIds: Id[]): Promise<CommitFeedEntry[]>
  // The commits that created these Beliefs, each once, in no particular order.
  commitsCreating(beliefIds: Id[]): Promise<CommitFeedEntry[]>
  // What this role wrote, the last first, and how many operations of it wrote anything.
  commitsBy(kind: ActorKind, limit: number): Promise<{ entries: CommitFeedEntry[]; total: number }>
  // At most `limit` Active Beliefs, chosen at random. Two calls can return the same ones.
  sampleActive(limit: number): Promise<Belief[]>
}
