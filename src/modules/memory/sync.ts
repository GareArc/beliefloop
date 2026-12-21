import {
  type Belief,
  type CommitFeed,
  type CommitFeedEntry,
  type EmbeddingModel,
  type Id,
  OperationError,
  OperationErrorCode,
  type Watermark,
} from "../../../contracts"
import { sameSpace, spaceId, toIndexed } from "./documents"
import type { IndexedDocument, ProjectionStore, StoredIndex } from "./ports"

export const DEFAULT_PAGE_SIZE = 50

export type SyncPorts = {
  feed: CommitFeed
  store: ProjectionStore
  encoder: EmbeddingModel
  pageSize?: number
}

export type SyncReport = {
  index: Id
  checkpoint: Watermark
  // Commits applied by this call.
  applied: number
  rebuilt: boolean
  activated: boolean
}

export type CatchUpOptions = { through?: Watermark; signal?: AbortSignal }

// Keeps the generation of the configured space in step with the Commit Log. Embedding happens before any transaction.
// The checkpoint moves only over a contiguous prefix that was applied in full, so a failure never skips a commit.
export function createProjectionSync({ feed, store, encoder, pageSize = DEFAULT_PAGE_SIZE }: SyncPorts) {
  const outsideRun = (signal?: AbortSignal) => ({ outsideRun: true as const, signal })

  async function embed(beliefs: Belief[], signal?: AbortSignal): Promise<IndexedDocument[]> {
    const indexed = beliefs.map(toIndexed)
    const documents: IndexedDocument[] = []
    for (let start = 0; start < indexed.length; start += pageSize) {
      const page = indexed.slice(start, start + pageSize)
      const { vectors } = await encoder.embed(
        page.map(({ text }) => text),
        outsideRun(signal),
      )
      documents.push(...page.map((belief, index) => ({ ...belief, vector: vectors[index]! })))
    }
    return documents
  }

  // A new generation of the configured space from one consistent snapshot. Loading is one transaction.
  async function build(signal?: AbortSignal): Promise<StoredIndex> {
    const id = `${await spaceId(encoder.space)}-${crypto.randomUUID().slice(0, 8)}`
    const { watermark, heads } = await feed.snapshot()
    const documents = await embed(heads, signal)
    await store.load({ id, space: encoder.space }, watermark, documents)
    return { id, space: encoder.space, checkpoint: watermark, active: false }
  }

  // The generation to keep current: the active one of this space, else the furthest one being built, else a new one.
  // A generation whose checkpoint the Commit Log does not hold was built from another Core state, such as a reset or
  // restored Core database, and is never resumed. A new one replaces it once it has caught up.
  async function target(signal?: AbortSignal): Promise<{ index: StoredIndex; rebuilt: boolean }> {
    const own = (await store.indexes()).filter(index => index.checkpoint !== null && sameSpace(index.space, encoder.space))
    const ordered = [...own.filter(index => index.active), ...own.filter(index => !index.active).sort((a, b) => b.checkpoint! - a.checkpoint!)]
    for (const index of ordered) if (await holds(feed, index.checkpoint!)) return { index, rebuilt: false }
    return { index: await build(signal), rebuilt: true }
  }

  async function replay(start: StoredIndex, options: CatchUpOptions) {
    const { through, signal } = options
    let index = start
    let applied = 0
    for (;;) {
      signal?.throwIfAborted()
      const from = index.checkpoint!
      if (through !== undefined && from >= through) return { index, applied }
      const limit = through === undefined ? pageSize : Math.min(pageSize, through - from)
      const page = await feed.read({ after: from, limit })
      const entries = contiguous(page, from)
      if (entries.length === 0) {
        if (page.some(entry => entry.commit.watermark > from)) throw skipped(from + 1)
        return { index, applied }
      }
      const { documents, to, failure } = await embedPrefix(entries, signal)
      if (to > from) {
        if (!(await store.apply(index.id, from, to, documents))) {
          // Another process moved this generation on. Continue from where it is.
          index = (await store.indexes()).find(candidate => candidate.id === index.id) ?? (await target(signal)).index
          continue
        }
        applied += to - from
        index = { ...index, checkpoint: to }
      }
      if (failure) throw failure
    }
  }

  // Embeds commit after commit and stops at the first that fails. What came before it can still be applied.
  async function embedPrefix(entries: CommitFeedEntry[], signal?: AbortSignal) {
    const latest = new Map<Id, IndexedDocument>()
    let to = entries[0]!.commit.watermark - 1
    for (const { commit, revisions } of entries) {
      try {
        for (const document of await embed(revisions, signal)) {
          const known = latest.get(document.ref.belief_id)
          if (!known || known.ref.revision < document.ref.revision) latest.set(document.ref.belief_id, document)
        }
      } catch (failure) {
        if (!(failure instanceof OperationError)) throw failure
        return { documents: [...latest.values()], to, failure }
      }
      to = commit.watermark
    }
    return { documents: [...latest.values()], to, failure: null }
  }

  async function finish(index: StoredIndex, applied: number, rebuilt: boolean, through?: Watermark): Promise<SyncReport> {
    // A generation serves once it has replayed what the log held when it looked. A bounded catch-up never switches.
    const caughtUp = through === undefined && (await feed.read({ after: index.checkpoint!, limit: 1 })).length === 0
    const activated = !index.active && caughtUp
    if (activated) await store.activate(index.id)
    return { index: index.id, checkpoint: index.checkpoint!, applied, rebuilt, activated }
  }

  return {
    // Applies what the log holds after the checkpoint, up to `through` if given. Builds the generation first if the
    // configured space has none, and switches to it once it has caught up.
    async catchUp(options: CatchUpOptions = {}): Promise<SyncReport> {
      const { index, rebuilt } = await target(options.signal)
      const replayed = await replay(index, options)
      return finish(replayed.index, replayed.applied, rebuilt, options.through)
    },
    // A fresh generation of the configured space from a snapshot plus replay. The current one serves until it is done.
    async rebuild(options: { signal?: AbortSignal } = {}): Promise<SyncReport> {
      const built = await build(options.signal)
      const replayed = await replay(built, options)
      return finish(replayed.index, replayed.applied, true)
    },
  }
}

export type ProjectionSync = ReturnType<typeof createProjectionSync>

// Entries after `from`, in order and without a gap. A repeated or skipped watermark ends the page there.
export function contiguous(entries: CommitFeedEntry[], from: Watermark): CommitFeedEntry[] {
  const fresh: CommitFeedEntry[] = []
  for (const entry of entries) {
    const expected = from + fresh.length + 1
    if (entry.commit.watermark < expected) continue
    if (entry.commit.watermark > expected) break
    fresh.push(entry)
  }
  return fresh
}

// Whether the Commit Log holds the commit at `checkpoint`. It has no gaps, so then it holds every commit before it. An
// outage rejects and is never taken as a missing commit.
export async function holds(feed: Pick<CommitFeed, "read">, checkpoint: Watermark): Promise<boolean> {
  if (checkpoint === 0) return true
  const [entry] = await feed.read({ after: checkpoint - 1, limit: 1 })
  return entry?.commit.watermark === checkpoint
}

// The log has no gaps. If a page shows one anyway, stop there rather than move past a commit.
const skipped = (watermark: Watermark) =>
  new OperationError(OperationErrorCode.Unavailable, `The Commit Log did not deliver commit ${watermark}`)
