import { and, count, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, type SQL, sql } from "drizzle-orm"
import {
  type Belief,
  beliefAsOf,
  BeliefKind,
  type BeliefRef,
  BeliefState,
  type Commit,
  CommitFeedEntry,
  type Id,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  type ReadOutcome,
  ReadStatus,
  type Source,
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
import { beliefs, beliefSpace, commits, sources } from "./schema/cognition"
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
  const store: BeliefStore = {
    get: ({ belief_id }) =>
      call(async () => {
        const [row] = await queries.select().from(beliefs).where(eq(beliefs.id, belief_id))
        return outcome(row && toBelief(row))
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
  const commitAt = async ({ belief_id }: BeliefRef, column: typeof beliefs.createdWatermark | typeof beliefs.retiredWatermark) =>
    outcome((await findEntry(sql`${commits.watermark} = (select ${column} from ${beliefs} where ${eq(beliefs.id, belief_id)})`))?.commit)
  const log: CommitLog = {
    findCommit: async id => outcome((await findEntry(eq(commits.operationId, id)))?.commit),
    async findOperation(id) {
      const entry = await findEntry(eq(commits.operationId, id))
      return outcome(entry && { commit: entry.commit, requestFingerprint: entry.requestFingerprint })
    },
    findCreation: ref => commitAt(ref, beliefs.createdWatermark),
    findRetirement: ref => commitAt(ref, beliefs.retiredWatermark),
    // Watermarks have no gaps, so a page of commits is a range.
    read: ({ after, limit }) =>
      call(async () => {
        const page = and(gt(commits.watermark, after), lte(commits.watermark, after + limit))!
        return (await readEntries(queries, page)).map(toFeedEntry)
      }),
    // One statement, so that the watermark and the Beliefs come from the same moment.
    snapshot: () =>
      call(async () => {
        const rows = await queries
          .select({ watermark: beliefSpace.watermark, belief: beliefs })
          .from(beliefSpace)
          .leftJoin(beliefs, sql`true`)
          .orderBy(beliefs.createdWatermark, beliefs.createdPosition)
        return { watermark: watermarkOf(rows), beliefs: rows.flatMap(({ belief }) => (belief ? [toBelief(belief)] : [])) }
      }),
  }
  return { beliefs: store, sources: sourceStore, log }
}

const contained = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`
// The IDs as one value, because a statement takes a limited number of them.
const listOf = (ids: Id[]) => sql`(select jsonb_array_elements_text(${contained(ids)}))`
const citesSource = (sourceId: Id) => sql`${beliefs.basis} @> ${contained({ source_refs: [{ source_id: sourceId }] })}`
// Whether a citation names one of these IDs, looked up in the JSON of the Basis.
const namesAny = (refs: "source_refs" | "premise_refs", id: "source_id" | "belief_id", ids: Id[]) =>
  sql`exists (select from jsonb_array_elements(${beliefs.basis} -> ${refs}::text) as cited(ref) where cited.ref ->> ${id}::text in ${listOf(ids)})`
const isRetired = isNotNull(beliefs.retiredWatermark)
const isActive = isNull(beliefs.retiredWatermark)
const isIn = (state: BeliefState | undefined) => state && (state === BeliefState.Retired ? isRetired : isActive)
const lastChangedFirst = [desc(sql`coalesce(${beliefs.retiredWatermark}, ${beliefs.createdWatermark})`), desc(sql`coalesce(${beliefs.retiredPosition}, ${beliefs.createdPosition})`)]
// Empty for a capture that is no text. The Providers admit a text only as valid UTF-8 without NUL.
const CONTENT = sql`case when ${sources.mediaType} like 'text/%' then convert_from(${sources.bytes}, 'UTF8') else '' end`
const within = (column: typeof beliefs.createdAt | typeof sources.capturedAt, from?: Timestamp, to?: Timestamp) => [from ? gte(column, from) : undefined, to ? lt(column, to) : undefined]
const SEARCHED = sql`lower(concat_ws(' ', ${beliefs.claim}, ${beliefs.subject}, ${beliefs.aspect}, ${beliefs.scope}))`

function bindCatalog({ db: queries, transaction }: Pick<Database, "db" | "transaction">): BeliefCatalog {
  const beliefsWhere = (which?: SQL) => queries.select().from(beliefs).where(which)
  const beliefsOf = (rows: (typeof beliefs.$inferSelect)[]) => rows.map(toBelief)
  const none: BeliefCountsByKind = { observed: 0, asserted: 0, inferred: 0 }

  return {
    // The page and the counts are two statements, so a write between them can show in one of them first.
    list: ({ state, kind, text, sourceId, sourceIds, limit, offset }) =>
      translated(async () => {
        const matches = [
          ...wordsOf(text).map(word => sql`strpos(${SEARCHED}, lower(${word}::text)) > 0`),
          ...(sourceId === undefined ? [] : [citesSource(sourceId)]),
          ...(sourceIds === undefined ? [] : [namesAny("source_refs", "source_id", sourceIds)]),
        ]
        const groups = await queries
          .select({ isRetired: sql<boolean>`${isRetired}`, kind: beliefs.kind, count: count() })
          .from(beliefs)
          .where(and(...matches))
          .groupBy(sql`1`, beliefs.kind)
        const counts = { [BeliefState.Active]: { ...none }, [BeliefState.Retired]: { ...none } }
        for (const group of groups) counts[group.isRetired ? BeliefState.Retired : BeliefState.Active][group.kind] = group.count
        const rows = await beliefsWhere(and(...matches, isIn(state), kind && eq(beliefs.kind, kind)))
          .orderBy(...lastChangedFirst)
          .limit(limit)
          .offset(offset)
        const states = state ? [state] : Object.values(BeliefState)
        const kinds = kind ? [kind] : Object.values(BeliefKind)
        const total = states.flatMap(each => kinds.map(of => counts[each][of])).reduce((sum, count) => sum + count, 0)
        return { beliefs: beliefsOf(rows), total, counts }
      }),

    search({ state, kind, ids, from, to, near, ...query }) {
      const { id, createdAt, claim, subject, aspect, scope } = beliefs
      const filters = and(isIn(state), kind && eq(beliefs.kind, kind), ids && sql`${id} in ${listOf(ids)}`, ...within(createdAt, from, to))
      // The filters apply before the limit, so that the first few are of what they let through.
      const nearest = near && sql`(
        select wanted.id, row_number() over (order by wanted.place) as place
        from jsonb_array_elements_text(${contained(near.ids)}) with ordinality as wanted(id, place)
        inner join ${beliefs} on ${id} = wanted.id
        where ${filters ?? sql`true`} order by wanted.place limit ${near.limit}
      ) as nearest`
      return rankedSearch(
        { transaction },
        {
          from: nearest ? sql`${beliefs} left join ${nearest} on nearest.id = ${id}` : sql`${beliefs}`,
          filters,
          id: sql`${id}`,
          at: sql`${createdAt}`,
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

    named: async beliefIds => (beliefIds.length === 0 ? [] : translated(async () => beliefsOf(await beliefsWhere(sql`${beliefs.id} in ${listOf(beliefIds)}`)))),

    citing: beliefId =>
      translated(async () => beliefsOf(await beliefsWhere(sql`${beliefs.basis} @> ${contained({ premise_refs: [{ belief_id: beliefId }] })}`).orderBy(...lastChangedFirst))),

    restingOn: async (beliefIds, { except = [], limit }) => {
      if (beliefIds.length === 0) return { beliefs: [], total: 0 }
      const matching = and(namesAny("premise_refs", "belief_id", beliefIds), except.length > 0 ? sql`${beliefs.id} not in ${listOf(except)}` : undefined)
      const rows = await translated(() =>
        queries
          .select({ belief: beliefs, total: sql<number>`(count(*) over ())::int` })
          .from(beliefs)
          .where(matching)
          .orderBy(beliefs.createdWatermark, beliefs.createdPosition)
          .limit(limit),
      )
      return { beliefs: beliefsOf(rows.map(({ belief }) => belief)), total: rows[0]?.total ?? 0 }
    },

    replacedBy: beliefId => translated(async () => beliefsOf(await beliefsWhere(eq(beliefs.replacedBy, beliefId)).orderBy(...lastChangedFirst))),

    sourcesOf: async sourceIds => {
      if (sourceIds.length === 0) return []
      const { bytes: _bytes, ...metadata } = getTableColumns(sources)
      return translated(async () => (await queries.select(metadata).from(sources).where(inArray(sources.id, sourceIds))).map(toSource))
    },

    citationsOf: sourceId =>
      translated(async () => {
        const citing = beliefsOf(await beliefsWhere(citesSource(sourceId)).orderBy(...lastChangedFirst))
        const citations = new Map(citing.flatMap(belief => belief.basis.source_refs.filter(ref => ref.source_id === sourceId).map(ref => [`${belief.id} ${ref.locator ?? ""}`, { ref, belief }] as const)))
        return [...citations.values()]
      }),

    commitsOf: async operationIds =>
      operationIds.length === 0 ? [] : translated(async () => (await readEntries(queries, inArray(commits.operationId, operationIds))).map(toFeedEntry)),

    commitsCreating: async beliefIds => {
      if (beliefIds.length === 0) return []
      const watermarks = queries.select({ watermark: beliefs.createdWatermark }).from(beliefs).where(sql`${beliefs.id} in ${listOf(beliefIds)}`)
      return translated(async () => (await readEntries(queries, inArray(commits.watermark, watermarks))).map(toFeedEntry))
    },

    commitsBy: (kind, limit) =>
      translated(async () => {
        const ofRole = eq(commits.actorKind, kind)
        const page = queries.select({ watermark: commits.watermark }).from(commits).where(ofRole).orderBy(desc(commits.watermark)).limit(limit)
        const entries = (await readEntries(queries, inArray(commits.watermark, page))).map(toFeedEntry)
        return { entries: entries.reverse(), total: await queries.$count(commits, ofRole) }
      }),

    sampleActive: limit => translated(async () => beliefsOf(await beliefsWhere(isActive).orderBy(sql`random()`).limit(limit))),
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
      append: ({ commit, beliefs: written, requestFingerprint }) =>
        call(async () => {
          checkEntry({ commit, beliefs: written }, nextWatermark)
          const { watermark, operation_id, actor, causes, changes } = commit
          await queries.insert(commits).values({
            watermark,
            operationId: operation_id,
            requestFingerprint,
            actorKind: actor.kind,
            actorId: actor.id,
            causes,
          })
          // The new ones first, because a retirement can name one of them as its replacement.
          const positioned = written.map((belief, position) => ({ belief, position, type: changes[position]!.type }))
          const created = positioned.filter(({ type }) => type === MutationType.Create)
          if (created.length > 0) await queries.insert(beliefs).values(created.map(({ belief, position }) => toCreatedRow(belief, position)))
          for (const { belief, position, type } of positioned) if (type === MutationType.Retire) await retire(queries, belief, position)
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
  const { commit, beliefs: written } = entry
  if (commit.watermark !== nextWatermark) throw invalid("The commit does not have the next watermark")
  const matches =
    written.length === commit.changes.length &&
    written.every(({ id, created_watermark, retirement }, index) => {
      const { type, belief } = commit.changes[index]!
      return id === belief.belief_id && (type === MutationType.Create ? created_watermark === nextWatermark && !retirement : retirement?.watermark === nextWatermark)
    })
  if (!matches) throw invalid("The Beliefs do not match the changes of the commit")
}

// Writes nothing but the retirement, and only once: the condition holds whoever calls and whatever was read before.
async function retire(queries: Queries, { id, retirement }: Belief, position: number): Promise<void> {
  const { at, watermark, reason, replaced_by } = retirement!
  const retired = await queries
    .update(beliefs)
    .set({ retiredWatermark: watermark, retiredPosition: position, retiredAt: at, retirementReason: reason, replacedBy: replaced_by?.belief_id })
    .where(and(eq(beliefs.id, id), isActive))
    .returning({ id: beliefs.id })
  if (retired.length === 0) throw invalid("Only an Active Belief can be retired")
}

// Each change of a commit is a creation or a retirement that carries its watermark. Consecutive rows with one watermark
// are one commit.
async function readEntries(queries: Queries, which: SQL): Promise<RecordedEntry[]> {
  const { id, createdWatermark, createdPosition, retiredWatermark, retiredPosition } = beliefs
  const rows = await queries
    .select({ commit: commits, belief: beliefs, type: sql<MutationType>`change.type` })
    .from(commits)
    .innerJoin(
      sql`lateral (
        select ${id} as id, ${createdPosition} as position, ${MutationType.Create}::text as type from ${beliefs} where ${createdWatermark} = ${commits.watermark}
        union all
        select ${id}, ${retiredPosition}, ${MutationType.Retire}::text from ${beliefs} where ${retiredWatermark} = ${commits.watermark}
      ) as change`,
      sql`true`,
    )
    .innerJoin(beliefs, sql`${id} = change.id`)
    .where(which)
    .orderBy(commits.watermark, sql`change.position`)
  return [...Map.groupBy(rows, row => row.commit.watermark).values()].map(group => {
    const { watermark, operationId, actorKind, actorId, causes, requestFingerprint } = group[0]!.commit
    const changes = group.map(({ type, belief }) => ({ type, belief: { belief_id: belief.id } }))
    const commit: Commit = { operation_id: operationId, watermark, actor: { kind: actorKind, id: actorId }, causes, changes }
    // A later retirement is no part of what this commit did.
    return { commit, beliefs: group.map(({ belief }) => beliefAsOf(toBelief(belief), watermark)!), requestFingerprint }
  })
}

const toFeedEntry = ({ commit, beliefs: written }: RecordedEntry): CommitFeedEntry => ({ commit, beliefs: written })

function outcome<T>(value: T | undefined): ReadOutcome<T> {
  return value === undefined ? { status: ReadStatus.NotFound } : { status: ReadStatus.Ok, value }
}

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

function toBelief(row: typeof beliefs.$inferSelect): Belief {
  const { id, subject, aspect, claim, scope, kind, confidence, basis, createdAt, createdWatermark, retiredAt, retiredWatermark, retirementReason, replacedBy } = row
  const content = { id, subject, aspect, claim, scope, kind, confidence, basis, created_at: createdAt, created_watermark: createdWatermark }
  if (retiredWatermark === null) return { ...content, state: BeliefState.Active }
  const retirement = { at: retiredAt!, watermark: retiredWatermark, reason: retirementReason!, ...(replacedBy !== null && { replaced_by: { belief_id: replacedBy } }) }
  return { ...content, state: BeliefState.Retired, retirement }
}

function toCreatedRow({ state: _state, retirement: _retirement, created_at, created_watermark, ...content }: Belief, position: number) {
  return { ...content, createdAt: created_at, createdWatermark: created_watermark, createdPosition: position }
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
