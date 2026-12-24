import type {
  BeliefRead,
  BeliefRef,
  Commit,
  CommitFeed,
  CommitFeedEntry,
  Id,
  PreparedSource,
  ReadOutcome,
  Source,
  Watermark,
} from "../../../contracts"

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
