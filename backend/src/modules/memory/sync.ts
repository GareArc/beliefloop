import {
  type Belief,
  BeliefState,
  type CommitFeed,
  type CommitFeedEntry,
  type EmbeddingModel,
  type Id,
  OperationError,
  OperationErrorCode,
  type VectorSpace,
  type Watermark,
} from "@beliefloop/contracts"
import { type Clock, systemClock } from "../../shared/clock"
import { sameSpace, spaceId, toEncoders, toIndexed } from "./documents"
import type { Encoder, Encoders, IndexChanges, IndexedDocument, ProjectionStore, StoredIndex } from "./ports"

export const DEFAULT_PAGE_SIZE = 50
const REST_MS = 5 * 60_000
const SHORT_REST_MS = 60_000

export type SyncPorts = {
  feed: CommitFeed
  store: ProjectionStore
  encoder: EmbeddingModel | Encoders
  pageSize?: number
  clock?: Clock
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

// Keeps the generation of the chosen space in step with the Commit Log. Embedding happens before any transaction.
// The checkpoint moves only over a contiguous prefix that was applied in full, so a failure never skips a commit.
export function createProjectionSync({ feed, store, encoder: chosen, pageSize = DEFAULT_PAGE_SIZE, clock = systemClock }: SyncPorts) {
  const encoders = toEncoders(chosen)
  const outsideRun = (signal?: AbortSignal) => ({ outsideRun: true as const, signal })
  // What was embedded and is not stored yet, by space. A try that fails anywhere before that leaves it to the next one, so
  // nobody pays for it twice. It is gone with the process.
  const kept = new Map<string, Map<string, number[]>>()
  // An earlier model that failed. A useless answer can cost money, and a provider that is gone would hold up every page of its
  // successor, so it is asked again after a while only.
  let resting: { space: VectorSpace; until: number } | null = null
  let isTidy = false

  const isChosen = async (space: VectorSpace) => sameSpace((await encoders.now()).space, space)

  async function embed(encoder: Encoder, beliefs: Belief[], signal?: AbortSignal, beforePage = async () => {}): Promise<IndexedDocument[]> {
    const id = await spaceId(encoder.space)
    const known = kept.get(id) ?? new Map<string, number[]>()
    kept.set(id, known)
    const size = Math.min(pageSize, encoder.maxTexts ?? pageSize)
    const indexed = beliefs.map(toIndexed)
    const missing = [...new Set(indexed.map(({ text }) => text))].filter(text => !known.has(text))
    for (let start = 0; start < missing.length; start += size) {
      await beforePage()
      const page = missing.slice(start, start + size)
      const { vectors } = await encoder.embed(page, outsideRun(signal))
      for (const [index, text] of page.entries()) known.set(text, vectors[index]!)
    }
    return indexed.map(belief => ({ ...belief, vector: known.get(belief.text)! }))
  }

  // What a process left behind that died while it loaded. Once in the life of this one is enough, and two that run at the same
  // time do not stop each other again and again. One that is finished after this look stays.
  async function tidy(): Promise<void> {
    if (isTidy) return
    for (const { id, checkpoint } of await store.indexes()) if (checkpoint === null) await store.dropUnfinished(id)
    isTidy = true
  }

  // A new generation of the space from one consistent snapshot.
  async function build(encoder: Encoder, signal?: AbortSignal): Promise<StoredIndex> {
    const space = await spaceId(encoder.space)
    const id = `${space}-${crypto.randomUUID().slice(0, 8)}`
    // Nobody finishes a build of another choice.
    for (const other of kept.keys()) if (other !== space) kept.delete(other)
    await tidy()
    const { watermark, beliefs } = await feed.snapshot()
    // A large index takes a while and can cost money. The earlier one goes on meanwhile, and a build that nobody wants any more
    // stops.
    const documents = await embed(encoder, beliefs, signal, async () => {
      if (!(await isChosen(encoder.space))) throw new OperationError(OperationErrorCode.Cancelled, "Another embedding was chosen meanwhile")
      await followEarlier(encoder, signal)
    })
    await store.load({ id, space: encoder.space }, watermark, documents).catch(async error => {
      // Best effort. What stays is no index to anybody. If only the last answer was lost, the index is complete and is used.
      await store.dropUnfinished(id).catch(() => {})
      throw error
    })
    kept.delete(space)
    return { id, space: encoder.space, checkpoint: watermark, active: false }
  }

  // The generation to keep current: the active one of this space, else the furthest one being built, else a new one.
  // A generation that does not follow this Commit Log was built from another Core state, such as a reset or restored Core
  // database, and is never resumed. A new one replaces it once it has caught up.
  async function target(encoder: Encoder, signal?: AbortSignal): Promise<{ index: StoredIndex; rebuilt: boolean }> {
    const own = (await store.indexes()).filter(index => index.checkpoint !== null && sameSpace(index.space, encoder.space))
    const ordered = [...own.filter(index => index.active), ...own.filter(index => !index.active).sort((a, b) => b.checkpoint! - a.checkpoint!)]
    for (const index of ordered) if (await follows(feed, store, index)) return { index, rebuilt: false }
    return { index: await build(encoder, signal), rebuilt: true }
  }

  // The index of an earlier choice serves until the new one is there, so it takes in new Beliefs too, with its own model. What
  // that model refuses keeps nobody from building the new one, and a search says how far the earlier one is.
  async function followEarlier(chosen: EmbeddingModel, signal?: AbortSignal): Promise<void> {
    const active = (await store.indexes()).find(index => index.active)
    if (!active || active.checkpoint === null || sameSpace(active.space, chosen.space) || !(await follows(feed, store, active))) return
    if (resting && sameSpace(active.space, resting.space) && clock.now().getTime() < resting.until) return
    const encoder = await encoders.forSpace(active.space)
    if (!encoder) return
    // If another process has replaced it meanwhile, there is nothing left to follow.
    await replay(encoder, active, { signal }, async () => null).catch(error => {
      if (!(error instanceof OperationError) || signal?.aborted) throw error
      // Nobody was asked during a pause.
      if (error.code === OperationErrorCode.Paused) return
      const rest = error.code === OperationErrorCode.Unavailable ? SHORT_REST_MS : REST_MS
      resting = { space: active.space, until: clock.now().getTime() + rest }
    })
  }

  type Replacement = () => Promise<StoredIndex | null>
  async function replay(encoder: Encoder, start: StoredIndex, options: CatchUpOptions, replacement: Replacement = async () => (await target(encoder, options.signal)).index) {
    const { through, signal } = options
    const space = await spaceId(encoder.space)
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
        // All is stored, also what another process was quicker to store.
        kept.delete(space)
        return { index, applied }
      }
      const { changes, to, failure } = await embedPrefix(encoder, entries, signal)
      if (to > from) {
        if (!(await store.apply(index.id, from, to, changes))) {
          // Another process moved this generation on. Continue from where it is.
          const present = (await store.indexes()).find(candidate => candidate.id === index.id) ?? (await replacement())
          if (!present) return { index, applied }
          index = present
          continue
        }
        for (const { text } of changes.created) kept.get(space)?.delete(text)
        applied += to - from
        index = { ...index, checkpoint: to }
      }
      if (failure) throw failure
    }
  }

  // Embeds what each commit created and stops at the first that fails. What came before it can still be applied.
  async function embedPrefix(encoder: Encoder, entries: CommitFeedEntry[], signal?: AbortSignal) {
    const changes: IndexChanges = { created: [], retired: [] }
    let to = entries[0]!.commit.watermark - 1
    for (const { commit, beliefs } of entries) {
      try {
        changes.created.push(...(await embed(encoder, beliefs.filter(({ state }) => state === BeliefState.Active), signal)))
      } catch (failure) {
        if (!(failure instanceof OperationError)) throw failure
        return { changes, to, failure }
      }
      changes.retired.push(...beliefs.flatMap(({ id, state }) => (state === BeliefState.Retired ? [id] : [])))
      to = commit.watermark
    }
    return { changes, to, failure: null }
  }

  async function finish(index: StoredIndex, applied: number, rebuilt: boolean, through?: Watermark): Promise<SyncReport> {
    // A generation serves once it has replayed what the log held when it looked. A bounded catch-up never switches, and neither
    // does a build that was overtaken by another choice, because it would delete the index that serves that one.
    const caughtUp = through === undefined && (await feed.read({ after: index.checkpoint!, limit: 1 })).length === 0
    const activated = !index.active && caughtUp && (await isChosen(index.space)) && (await store.activate(index.id))
    return { index: index.id, checkpoint: index.checkpoint!, applied, rebuilt, activated }
  }

  return {
    // Applies what the log holds after the checkpoint, up to `through` if given. Builds the generation first if the
    // chosen space has none, and switches to it once it has caught up. Another choice meanwhile counts from the next call on.
    async catchUp(options: CatchUpOptions = {}): Promise<SyncReport> {
      const encoder = await encoders.now()
      await followEarlier(encoder, options.signal)
      const { index, rebuilt } = await target(encoder, options.signal)
      const replayed = await replay(encoder, index, options)
      return finish(replayed.index, replayed.applied, rebuilt, options.through)
    },
    // Only for as long as the chosen model cannot be used: what is there takes in what was committed since.
    async follow(options: { signal?: AbortSignal } = {}): Promise<void> {
      await followEarlier(await encoders.now(), options.signal)
    },
    // A fresh generation of the chosen space from a snapshot plus replay. The current one serves until it is done.
    async rebuild(options: { signal?: AbortSignal } = {}): Promise<SyncReport> {
      const encoder = await encoders.now()
      const built = await build(encoder, options.signal)
      const replayed = await replay(encoder, built, options)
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

// Whether the index was built from this Commit Log: the log holds the commit at its checkpoint, and the index holds the Beliefs
// of that commit. A Core that was restored from a backup reaches the same number again with other Beliefs. The log has no
// gaps, so then it holds every commit before it. An outage rejects and is never taken as a missing commit.
export async function follows(feed: Pick<CommitFeed, "read">, store: Pick<ProjectionStore, "lacks">, { id, checkpoint }: StoredIndex): Promise<boolean> {
  if (!checkpoint) return checkpoint === 0
  const [entry] = await feed.read({ after: checkpoint - 1, limit: 1 })
  return entry?.commit.watermark === checkpoint && !(await store.lacks(id, entry.beliefs.map(belief => belief.id)))
}

// The log has no gaps. If a page shows one anyway, stop there rather than move past a commit.
const skipped = (watermark: Watermark) =>
  new OperationError(OperationErrorCode.Unavailable, `The Commit Log did not deliver commit ${watermark}`)
