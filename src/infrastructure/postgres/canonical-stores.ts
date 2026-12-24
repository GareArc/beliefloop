import { and, eq, getTableColumns, gt, lte, type SQL, sql } from "drizzle-orm"
import {
  type Belief,
  type BeliefChange,
  type BeliefRef,
  type Commit,
  CommitFeedEntry,
  currentState,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  type ReadOutcome,
  ReadStatus,
  type Source,
  type Watermark,
} from "../../../contracts"
import type {
  BeliefStore,
  CommitLog,
  RecordedOperation,
  SourceStore,
  UnitOfWork,
  WriteTransaction,
} from "../../modules/cognitive-core"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { beliefHeads, beliefRevisions, beliefSpace, commits, sources } from "./schema/cognition"
import { type Queries, transactionEnded } from "./transaction"

// How a store runs its calls: every failure leaves translated, and a transaction also keeps track of them.
type Call = <T>(work: () => Promise<T>) => Promise<T>
type RecordedEntry = RecordedOperation & CommitFeedEntry

export function createCanonicalStores(database: Database) {
  const unitOfWork: UnitOfWork = {
    write: work =>
      database.transaction(async queries => {
        const watermark = await lockSpace(queries)
        const calls = trackCalls()
        const result = await work(bindTransaction(queries, calls.run, watermark + 1))
        calls.finish()
        return result
      }),
  }
  return { ...bindReads(database.db, translated), unitOfWork }
}

// The Beliefs as one transaction of another store sees them.
export const beliefsIn = (queries: Queries): BeliefStore => bindReads(queries, translated).beliefs

function bindReads(queries: Queries, call: Call) {
  const beliefs: BeliefStore = {
    get: ref =>
      call(async () => {
        const [row] = await queries
          .select({ revision: beliefRevisions, head: beliefHeads.revision })
          .from(beliefRevisions)
          .innerJoin(beliefHeads, eq(beliefHeads.beliefId, beliefRevisions.beliefId))
          .where(isRevision(ref))
        return outcome(row && { belief: toBelief(row.revision), head: { ...ref, revision: row.head } })
      }),
  }

  const { bytes, ...metadata } = getTableColumns(sources)
  const sourceStore: SourceStore = {
    findSource: id =>
      call(async () => {
        const [row] = await queries.select(metadata).from(sources).where(eq(sources.id, id))
        return outcome(row && toSource(row))
      }),
    findCapture: id =>
      call(async () => {
        const [row] = await queries.select().from(sources).where(eq(sources.id, id))
        return outcome(row && { source: toSource(row), bytes: row.bytes })
      }),
  }

  const findEntry = (which: SQL) => call(async () => (await readEntries(queries, which))[0])
  const log: CommitLog = {
    findCommit: async id => outcome((await findEntry(eq(commits.operationId, id)))?.commit),
    async findOperation(id) {
      const entry = await findEntry(eq(commits.operationId, id))
      return outcome(entry && { commit: entry.commit, requestFingerprint: entry.requestFingerprint, states: entry.states })
    },
    async findCommitOf(ref) {
      const producer = sql`(select ${beliefRevisions.watermark} from ${beliefRevisions} where ${isRevision(ref)})`
      return outcome((await findEntry(eq(commits.watermark, producer)))?.commit)
    },
    // Watermarks have no gaps, so a page of commits is a range.
    read: ({ after, limit }) =>
      call(async () => {
        const page = and(gt(commits.watermark, after), lte(commits.watermark, after + limit))!
        return (await readEntries(queries, page)).map(({ commit, revisions }) => ({ commit, revisions }))
      }),
    // One statement, so that the watermark and the heads come from the same moment.
    snapshot: () =>
      call(async () => {
        const rows = await queries
          .select({ watermark: beliefSpace.watermark, revision: beliefRevisions })
          .from(beliefSpace)
          .leftJoin(beliefHeads, sql`true`)
          .leftJoin(
            beliefRevisions,
            and(eq(beliefRevisions.beliefId, beliefHeads.beliefId), eq(beliefRevisions.revision, beliefHeads.revision)),
          )
          .orderBy(beliefRevisions.watermark, beliefRevisions.position)
        const heads = rows.flatMap(({ revision }) => (revision ? [toBelief(revision)] : []))
        return { watermark: watermarkOf(rows), heads }
      }),
  }
  return { beliefs, sources: sourceStore, log }
}

function bindTransaction(queries: Queries, call: Call, nextWatermark: Watermark): WriteTransaction {
  const reads = bindReads(queries, call)
  return {
    nextWatermark,
    beliefs: reads.beliefs,
    sources: {
      ...reads.sources,
      add: captures =>
        call(async () => {
          if (captures.length > 0) await queries.insert(sources).values(captures.map(toSourceRow))
        }),
    },
    log: {
      ...reads.log,
      append: ({ commit, revisions, requestFingerprint }) =>
        call(async () => {
          checkEntry({ commit, revisions }, nextWatermark)
          const { watermark, operation_id, actor, causes, changes } = commit
          await queries.insert(commits).values({
            watermark,
            operationId: operation_id,
            requestFingerprint,
            actorKind: actor.kind,
            actorId: actor.id,
            causes,
          })
          await queries
            .insert(beliefRevisions)
            .values(revisions.map((belief, position) => ({ ...toRevisionRow(belief), watermark, position })))
          for (const change of changes) await moveHead(queries, change)
          await queries.update(beliefSpace).set({ watermark })
        }),
    },
  }
}

function trackCalls() {
  let ended = false
  let pending = 0
  let failed: { error: unknown } | undefined
  const run: Call = async work => {
    if (ended) throw transactionEnded()
    pending++
    try {
      return await translated(work)
    } catch (error) {
      failed ??= { error }
      throw error
    } finally {
      pending--
    }
  }
  return {
    run,
    finish() {
      ended = true
      if (failed) throw failed.error
      if (pending > 0) throw invalid("A store call was not awaited")
    },
  }
}

// Holding this row until the commit is what makes watermarks gapless and visible in order. Another store that holds it
// keeps every canonical write out meanwhile.
export async function lockSpace(queries: Queries): Promise<Watermark> {
  return watermarkOf(await queries.select().from(beliefSpace).for("update"))
}

function watermarkOf(rows: { watermark: Watermark }[]): Watermark {
  const [space] = rows
  if (!space) throw new DatabaseError(OperationErrorCode.Misconfigured, "The Belief Space row is missing")
  return space.watermark
}

function checkEntry(entry: CommitFeedEntry, nextWatermark: Watermark): void {
  if (!CommitFeedEntry.safeParse(entry).success) throw invalid("The commit does not satisfy its contract")
  const { commit, revisions } = entry
  if (commit.watermark !== nextWatermark) throw invalid("The commit does not have the next watermark")
  const { changes } = commit
  const matches =
    revisions.length === changes.length &&
    revisions.every(({ id, revision }, index) => {
      const { after } = changes[index]!
      return id === after.belief_id && revision === after.revision
    })
  if (!matches) throw invalid("The revisions do not match the changes of the commit")
}

async function moveHead(queries: Queries, { before, after }: BeliefChange): Promise<void> {
  const head = { beliefId: after.belief_id, revision: after.revision }
  if (before === null) {
    await queries.insert(beliefHeads).values(head)
    return
  }
  const isExpected = and(eq(beliefHeads.beliefId, before.belief_id), eq(beliefHeads.revision, before.revision))
  const moved = await queries.update(beliefHeads).set(head).where(isExpected).returning()
  if (moved.length === 0) throw invalid("A revision does not follow the current head")
}

// The join gives one row per revision, ordered, so consecutive rows with one watermark are one commit.
async function readEntries(queries: Queries, which: SQL): Promise<RecordedEntry[]> {
  const rows = await queries
    .select({ commit: commits, revision: beliefRevisions })
    .from(commits)
    .innerJoin(beliefRevisions, eq(beliefRevisions.watermark, commits.watermark))
    .where(which)
    .orderBy(commits.watermark, beliefRevisions.position)
  const byWatermark = Map.groupBy(rows, row => row.commit.watermark)
  return [...byWatermark.values()].map(group => {
    const recorded = group[0]!.commit
    const revisions = group.map(row => toBelief(row.revision))
    const states = group.map(row => row.revision.state)
    return { commit: toCommit(recorded, revisions), revisions, requestFingerprint: recorded.requestFingerprint, states }
  })
}

// The cast lets a revision beyond the column's range be looked up and simply not be found.
const isRevision = (ref: BeliefRef): SQL =>
  and(eq(beliefRevisions.beliefId, ref.belief_id), sql`${beliefRevisions.revision} = ${ref.revision}::bigint`)!

function outcome<T>(value: T | undefined): ReadOutcome<T> {
  return value === undefined ? { status: ReadStatus.NotFound } : { status: ReadStatus.Ok, value }
}

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

function toCommit(row: typeof commits.$inferSelect, revisions: Belief[]): Commit {
  return {
    operation_id: row.operationId,
    watermark: row.watermark,
    actor: { kind: row.actorKind, id: row.actorId },
    causes: row.causes,
    changes: revisions.map(({ id, revision }) => ({
      before: revision === 1 ? null : { belief_id: id, revision: revision - 1 },
      after: { belief_id: id, revision },
    })),
  }
}

function toBelief(row: typeof beliefRevisions.$inferSelect): Belief {
  const { beliefId, state, retirementReason, replacedBy, recordedAt, watermark, position, ...content } = row
  return {
    id: beliefId,
    ...content,
    state: currentState(state),
    ...(retirementReason !== null && { retirement_reason: retirementReason }),
    ...(replacedBy !== null && { replaced_by: replacedBy }),
    recorded_at: recordedAt,
  }
}

function toRevisionRow({ id, retirement_reason, replaced_by, recorded_at, ...content }: Belief) {
  return { beliefId: id, ...content, retirementReason: retirement_reason, replacedBy: replaced_by, recordedAt: recorded_at }
}

function toSource(row: Omit<typeof sources.$inferSelect, "bytes">): Source {
  return {
    id: row.id,
    media_type: row.mediaType,
    content_hash: row.contentHash,
    captured_at: row.capturedAt,
    origin: { location: row.originLocation, ...(row.originVersion !== null && { version: row.originVersion }) },
    coverage: row.coverage,
  }
}

function toSourceRow({ source, bytes }: PreparedSource): typeof sources.$inferInsert {
  return {
    id: source.id,
    mediaType: source.media_type,
    contentHash: source.content_hash,
    capturedAt: source.captured_at,
    originLocation: source.origin.location,
    originVersion: source.origin.version,
    coverage: source.coverage,
    bytes,
  }
}
