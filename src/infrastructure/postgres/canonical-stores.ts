import { and, desc, eq, exists, getTableColumns, gt, gte, inArray, lt, lte, not, type SQL, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import {
  type Belief,
  type BeliefChange,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  BeliefState,
  type Commit,
  CommitFeedEntry,
  currentState,
  type Id,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  type ReadOutcome,
  ReadStatus,
  type Source,
  type SourceRef,
  type Timestamp,
  type Watermark,
} from "../../../contracts"
import type {
  BeliefCatalog,
  BeliefCountsByKind,
  BeliefStore,
  CommitLog,
  RecordedOperation,
  SourceStore,
  UnitOfWork,
  WriteTransaction,
} from "../../modules/cognitive-core"
import { wordsOf } from "../../shared/ranked"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { beliefHeads, beliefRevisions, beliefSpace, commits, sources } from "./schema/cognition"
import { linesHolding, rankedSearch } from "./ranked-search"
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
  return { ...bindReads(database.db, translated), catalog: bindCatalog(database), unitOfWork }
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
        return (await readEntries(queries, page)).map(toFeedEntry)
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

// An ID or a revision that a citation names, looked up in the JSON of a Basis. Every wording counts, because a Belief from
// before version 0.6 can have cited something in an earlier one.
const someRevision = alias(beliefRevisions, "some_revision")
const cites = (queries: Queries, part: SQL) =>
  exists(
    queries
      .select({ one: sql`1` })
      .from(someRevision)
      .where(and(eq(someRevision.beliefId, beliefRevisions.beliefId), sql`${someRevision.basis} @> ${part}`)),
  )
// One look at each citation, because a repository can have thousands of captures.
const citesAny = (queries: Queries, sourceIds: Id[]) => {
  const cited = queries
    .select({ beliefId: someRevision.beliefId })
    .from(someRevision)
    .where(sql`exists (select 1 from jsonb_array_elements(${someRevision.basis} -> 'source_refs') as cited(ref) where cited.ref ->> 'source_id' in (select jsonb_array_elements_text(${contained(sourceIds)})))`)
  return inArray(beliefRevisions.beliefId, cited)
}
// Whether a JSON reference is one of these exact revisions.
const isOneOf = (ref: SQL, refs: BeliefRef[]) => sql`${ref} in (select jsonb_array_elements(${contained(refs.map(({ belief_id, revision }) => ({ belief_id, revision })))}))`
const REF_OF_ROW = sql`jsonb_build_object('belief_id', ${beliefRevisions.beliefId}, 'revision', ${beliefRevisions.revision})`
const contained = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`
const isRetired = eq(beliefRevisions.state, BeliefState.Retired)
// Empty for a capture that is no text. The Providers admit a text only as valid UTF-8 without NUL.
const CONTENT = sql`case when ${sources.mediaType} like 'text/%' then convert_from(${sources.bytes}, 'UTF8') else '' end`
const within = (column: typeof beliefRevisions.recordedAt | typeof sources.capturedAt, from?: Timestamp, to?: Timestamp) => [from ? gte(column, from) : undefined, to ? lt(column, to) : undefined]
const SEARCHED = sql`lower(concat_ws(' ', ${beliefRevisions.claim}, ${beliefRevisions.subject}, ${beliefRevisions.aspect}, ${beliefRevisions.scope}))`

function bindCatalog({ db: queries, transaction }: Pick<Database, "db" | "transaction">): BeliefCatalog {
  const isHead = and(eq(beliefRevisions.beliefId, beliefHeads.beliefId), eq(beliefRevisions.revision, beliefHeads.revision))
  const newestFirst = [desc(beliefRevisions.watermark), desc(beliefRevisions.position)]
  const headsWhere = (which?: SQL) =>
    queries.select({ revision: beliefRevisions }).from(beliefHeads).innerJoin(beliefRevisions, isHead).where(which)
  const beliefsOf = (rows: { revision: typeof beliefRevisions.$inferSelect }[]) => rows.map(({ revision }) => toBelief(revision))
  const none: BeliefCountsByKind = { observed: 0, asserted: 0, inferred: 0 }

  return {
    // The page and the counts are two statements, so a write between them can show in one of them first.
    list: ({ state, kind, text, sourceId, sourceIds, limit, offset }) =>
      translated(async () => {
        const matches = [
          ...wordsOf(text).map(word => sql`strpos(${SEARCHED}, lower(${word}::text)) > 0`),
          ...(sourceId === undefined ? [] : [cites(queries, contained({ source_refs: [{ source_id: sourceId }] }))]),
          ...(sourceIds === undefined ? [] : [citesAny(queries, sourceIds)]),
        ]
        const groups = await queries
          .select({ isRetired: sql<boolean>`${isRetired}`, kind: beliefRevisions.kind, count: sql<number>`count(*)::int` })
          .from(beliefHeads)
          .innerJoin(beliefRevisions, isHead)
          .where(and(...matches))
          .groupBy(sql`1`, beliefRevisions.kind)
        const counts = { [BeliefState.Active]: { ...none }, [BeliefState.Retired]: { ...none } }
        for (const group of groups) counts[group.isRetired ? BeliefState.Retired : BeliefState.Active][group.kind] = group.count
        const rows = await headsWhere(
          and(
            ...matches,
            state && (state === BeliefState.Retired ? isRetired : sql`not ${isRetired}`),
            kind && eq(beliefRevisions.kind, kind),
          ),
        )
          .orderBy(...newestFirst)
          .limit(limit)
          .offset(offset)
        const states = state ? [state] : Object.values(BeliefState)
        const kinds = kind ? [kind] : Object.values(BeliefKind)
        const total = states.flatMap(each => kinds.map(of => counts[each][of])).reduce((sum, count) => sum + count, 0)
        return { beliefs: beliefsOf(rows), total, counts }
      }),

    search({ state, kind, ids, from, to, near, ...query }) {
      const { beliefId, revision, recordedAt, claim, subject, aspect, scope } = beliefRevisions
      const filters = and(
        state && (state === BeliefState.Retired ? isRetired : sql`not ${isRetired}`),
        kind && eq(beliefRevisions.kind, kind),
        ids && sql`${beliefId} in (select jsonb_array_elements_text(${contained(ids)}))`,
        ...within(recordedAt, from, to),
      )
      const heads = sql`${beliefHeads} inner join ${beliefRevisions} on ${isHead}`
      // The filters apply before the limit, so that the first few are of what they let through.
      const nearest = near && sql`(
        select wanted.id, row_number() over (order by wanted.place) as place
        from jsonb_array_elements_text(${contained(near.ids)}) with ordinality as wanted(id, place)
        inner join ${beliefHeads} on ${beliefHeads.beliefId} = wanted.id inner join ${beliefRevisions} on ${isHead}
        where ${filters ?? sql`true`} order by wanted.place limit ${near.limit}
      ) as nearest`
      return rankedSearch(
        { transaction },
        {
          from: nearest ? sql`${heads} left join ${nearest} on nearest.id = ${beliefId}` : heads,
          filters,
          id: sql`${beliefId}`,
          key: sql`${beliefId} || '@' || ${revision}`,
          at: sql`${recordedAt}`,
          title: sql`${claim}`,
          texts: [subject, aspect, scope].map(column => sql`${column}`),
          near: near && sql`nearest.place`,
        },
        query,
      )
    },
    searchSources({ from, to, ...query }) {
      const { id, capturedAt, originLocation, originVersion } = sources
      return rankedSearch(
        { transaction },
        {
          // Decoded once for each capture, and only if there is a text to look for.
          from: query.isTyped || query.text === undefined ? sql`${sources}` : sql`${sources} cross join lateral (select ${CONTENT} as text offset 0) as content`,
          filters: and(...within(capturedAt, from, to)),
          id: sql`${id}`,
          at: sql`${capturedAt}`,
          title: sql`${originLocation}`,
          texts: [sql`coalesce(${originVersion}, '')`, sql`content.text`],
        },
        query,
      )
    },
    linesOf: (sourceIds, words) =>
      sourceIds.length === 0 ? Promise.resolve(new Map()) : translated(() => linesHolding(queries, sql`select ${sources.id} as id, ${CONTENT} as text from ${sources} where ${inArray(sources.id, sourceIds)}`, words)),

    revisionsOf: beliefId =>
      translated(async () => {
        const rows = await queries.select().from(beliefRevisions).where(eq(beliefRevisions.beliefId, beliefId)).orderBy(beliefRevisions.revision)
        return rows.map(toBelief)
      }),

    citing: beliefId =>
      translated(async () =>
        beliefsOf(await headsWhere(cites(queries, contained({ premise_refs: [{ belief_id: beliefId }] }))).orderBy(...newestFirst)),
      ),

    restingOn: async (refs, { except = [], exceptBeliefs = [], limit }) => {
      if (refs.length === 0) return { revisions: [], total: { beliefs: 0, revisions: 0 } }
      const matching = queries.$with("matching").as(
        queries
          .select({ beliefId: beliefRevisions.beliefId, revision: beliefRevisions.revision, place: sql<unknown>`array[${beliefRevisions.watermark}, ${beliefRevisions.position}]`.as("place") })
          .from(beliefRevisions)
          .where(
            and(
              sql`exists (select from jsonb_array_elements(${beliefRevisions.basis} -> 'premise_refs') as premise(ref) where ${isOneOf(sql`premise.ref`, refs)})`,
              except.length > 0 ? not(isOneOf(REF_OF_ROW, except)) : undefined,
              exceptBeliefs.length > 0 ? sql`${beliefRevisions.beliefId} not in (select jsonb_array_elements_text(${contained(exceptBeliefs)}))` : undefined,
            ),
          ),
      )
      const page = queries.$with("page").as(
        queries
          .select({
            id: sql<Id>`${matching.beliefId}`.as("id"),
            first: sql<unknown>`min(${matching.place})`.as("first"),
            beliefs: sql<number>`(count(*) over ())::int`.as("beliefs"),
            revisions: sql<number>`(sum(count(*)) over ())::int`.as("revisions"),
          })
          .from(matching)
          .groupBy(matching.beliefId)
          .orderBy(sql`min(${matching.place})`)
          .limit(limit),
      )
      const rows = await translated(() =>
        queries
          .with(matching, page)
          .select({ revision: beliefRevisions, beliefs: page.beliefs, revisions: page.revisions })
          .from(page)
          .innerJoin(matching, eq(matching.beliefId, page.id))
          .innerJoin(beliefRevisions, and(eq(beliefRevisions.beliefId, matching.beliefId), eq(beliefRevisions.revision, matching.revision)))
          .orderBy(page.first, beliefRevisions.revision),
      )
      const [{ beliefs, revisions } = { beliefs: 0, revisions: 0 }] = rows
      return { revisions: beliefsOf(rows), total: { beliefs, revisions } }
    },

    replacedBy: beliefId =>
      translated(async () =>
        beliefsOf(await headsWhere(sql`${beliefRevisions.replacedBy} ->> 'belief_id' = ${beliefId}`).orderBy(...newestFirst)),
      ),

    headsOf: async beliefIds =>
      beliefIds.length === 0 ? [] : translated(async () => beliefsOf(await headsWhere(inArray(beliefHeads.beliefId, beliefIds)))),

    exactly: async refs =>
      refs.length === 0
        ? []
        : translated(async () => {
            const named = new Set(refs.map(beliefKey))
            const ids = [...new Set(refs.map(({ belief_id }) => belief_id))]
            const rows = await queries.select().from(beliefRevisions).where(inArray(beliefRevisions.beliefId, ids))
            return rows.map(toBelief).filter(({ id, revision }) => named.has(beliefKey({ belief_id: id, revision })))
          }),

    sourcesOf: async sourceIds => {
      if (sourceIds.length === 0) return []
      const { bytes: _bytes, ...metadata } = getTableColumns(sources)
      return translated(async () => (await queries.select(metadata).from(sources).where(inArray(sources.id, sourceIds))).map(toSource))
    },

    citationsOf: sourceId =>
      translated(async () => {
        const rows = await queries
          .select({ revision: beliefRevisions, cited: someRevision.basis, number: someRevision.revision })
          .from(someRevision)
          .innerJoin(beliefHeads, eq(beliefHeads.beliefId, someRevision.beliefId))
          .innerJoin(beliefRevisions, isHead)
          .where(sql`${someRevision.basis} @> ${contained({ source_refs: [{ source_id: sourceId }] })}`)
          .orderBy(...newestFirst, someRevision.revision)
        const citations = new Map<string, { ref: SourceRef; belief: Belief; revisions: number[] }>()
        for (const { revision, cited, number } of rows) {
          for (const ref of cited.source_refs.filter(({ source_id }) => source_id === sourceId)) {
            const key = `${revision.beliefId} ${ref.locator ?? ""}`
            const known = citations.get(key)
            if (known) known.revisions.push(number)
            else citations.set(key, { ref, belief: toBelief(revision), revisions: [number] })
          }
        }
        return [...citations.values()]
      }),

    commitsOf: async operationIds =>
      operationIds.length === 0 ? [] : translated(async () => (await readEntries(queries, inArray(commits.operationId, operationIds))).map(toFeedEntry)),

    commitsWriting: async refs => {
      if (refs.length === 0) return []
      const watermarks = queries.select({ watermark: beliefRevisions.watermark }).from(beliefRevisions).where(isOneOf(REF_OF_ROW, refs))
      return translated(async () => (await readEntries(queries, inArray(commits.watermark, watermarks))).map(toFeedEntry))
    },

    commitsBy: (kind, limit) =>
      translated(async () => {
        const ofRole = eq(commits.actorKind, kind)
        const page = queries.select({ watermark: commits.watermark }).from(commits).where(ofRole).orderBy(desc(commits.watermark)).limit(limit)
        const entries = (await readEntries(queries, inArray(commits.watermark, page))).map(toFeedEntry)
        return { entries: entries.reverse(), total: await queries.$count(commits, ofRole) }
      }),

    sampleActive: limit => translated(async () => beliefsOf(await headsWhere(sql`not ${isRetired}`).orderBy(sql`random()`).limit(limit))),
  }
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

const toFeedEntry = ({ commit, revisions }: RecordedEntry): CommitFeedEntry => ({ commit, revisions })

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
