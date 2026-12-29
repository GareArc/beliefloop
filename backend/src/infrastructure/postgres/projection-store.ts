import { and, eq, inArray, isNull, ne, type SQL, sql } from "drizzle-orm"
import {
  type BeliefRef,
  BeliefState,
  type Id,
  OperationError,
  OperationErrorCode,
  VectorSpace,
} from "@beliefloop/contracts"
import {
  byContent,
  type ChannelLimits,
  type IndexedBelief,
  type IndexedDocument,
  LEXICAL_THRESHOLD,
  type Neighbor,
  NeighborRelation,
  type ProjectionStore,
  type Scored,
  type StoredIndex,
} from "../../modules/memory"
import type { Database } from "./database"
import { translated } from "./errors"
import { projectionDocuments as documents, projectionIndexes as indexes } from "../../../db/memory/schema/projection"
import type { Queries } from "./transaction"

// Rows per insert statement, far below the parameter limit of PostgreSQL.
const ROWS_PER_INSERT = 200

const RELATION_ORDER = [NeighborRelation.Cites, NeighborRelation.CitedBy, NeighborRelation.SharesSource]

export function createProjectionStore(database: Database): ProjectionStore {
  const { db } = database
  const readOnly = <T>(work: (queries: Queries) => Promise<T>) =>
    database.transaction(async queries => {
      // Every statement of the work then sees the same snapshot, so a search never mixes two generations.
      await queries.execute(sql`set transaction isolation level repeatable read, read only`)
      return work(queries)
    })

  return {
    indexes: () => translated(async () => (await db.select().from(indexes).orderBy(indexes.id)).map(toIndex)),

    async load({ id, space }, at, loaded) {
      // Each part holds the row, so that a switch to another generation waits for it and then deletes the part too.
      const locked = async (queries: Queries) => {
        const [row] = await queries.select().from(indexes).where(eq(indexes.id, id)).for("update")
        if (!row) throw new OperationError(OperationErrorCode.Unavailable, `Another generation has replaced ${id} meanwhile`)
        return toIndex(row)
      }
      await translated(() => db.insert(indexes).values({ id, space, checkpoint: null, active: false }).onConflictDoNothing())
      for (let start = 0; start < loaded.length; start += ROWS_PER_INSERT) {
        const isOpen = await database.transaction(async queries => {
          const index = await locked(queries)
          if (index.checkpoint !== null) return false
          await insert(queries, id, index.space, loaded.slice(start, start + ROWS_PER_INSERT))
          return true
        })
        if (!isOpen) return false
      }
      return database.transaction(async queries => {
        if ((await locked(queries)).checkpoint !== null) return false
        await queries.update(indexes).set({ checkpoint: at }).where(eq(indexes.id, id))
        return true
      })
    },

    apply: (indexId, from, to, { created, retired }) =>
      database.transaction(async queries => {
        const moved = await queries
          .update(indexes)
          .set({ checkpoint: to })
          .where(and(eq(indexes.id, indexId), eq(indexes.checkpoint, from)))
          .returning()
        if (moved.length === 0) return false
        await insert(queries, indexId, toIndex(moved[0]!).space, created)
        // After the insert, because one step can create a Belief and retire it.
        const targets = and(eq(documents.indexId, indexId), inArray(documents.beliefId, retired))
        if (retired.length > 0) await queries.update(documents).set({ state: BeliefState.Retired }).where(targets)
        return true
      }),

    activate: indexId =>
      database.transaction(async queries => {
        const [found] = await queries.select({ id: indexes.id }).from(indexes).where(eq(indexes.id, indexId)).for("update")
        if (!found) return false
        await queries.delete(indexes).where(ne(indexes.id, indexId))
        await queries.update(indexes).set({ active: true }).where(eq(indexes.id, indexId))
        return true
      }),

    async lacks(indexId, beliefIds) {
      if (beliefIds.length === 0) return false
      const present = db.select({ one: sql`1` }).from(documents).where(and(eq(documents.indexId, indexId), sql`${documents.beliefId} = wanted.id`))
      const [row] = await translated(() =>
        db.execute<{ lacks: boolean }>(sql`select exists(select 1 from ${indexes} where ${eq(indexes.id, indexId)})
          and exists(select 1 from unnest(${textArray(beliefIds)}) as wanted(id) where not exists(${present})) as lacks`),
      )
      return row!.lacks
    },

    dropUnfinished: indexId => translated(async () => void (await db.delete(indexes).where(and(eq(indexes.id, indexId), isNull(indexes.checkpoint))))),

    view: query =>
      readOnly(async queries => {
        const index = await findActive(queries, query.indexId)
        if (!index) return null
        const visible = and(eq(documents.indexId, index.id), stateFilter(query))!
        const similarity = sql`word_similarity(${query.text}, ${documents.text})`
        const matching = and(visible, sql`${similarity} >= ${LEXICAL_THRESHOLD}`)!
        const lexical = query.lexical === false ? [] : await scored(queries, similarity, matching, query.limit)
        if (query.vector && query.vector.length !== index.space.dimensions) {
          throw invalid("The query vector has another dimension")
        }
        const cosine = query.vector && sql`1 - (${documents.embedding}::vector <=> ${JSON.stringify(query.vector)}::text::vector)`
        const semantic = cosine ? await scored(queries, cosine, visible, query.limit) : []
        const { neighbors } = await findNeighbors(queries, index.id, query.seedsFor(lexical, semantic), query)
        return { index, lexical, semantic, neighbors }
      }),

    neighbors: (indexId, from, limits) =>
      readOnly(async queries => {
        const index = await findActive(queries, indexId)
        if (!index) return null
        return { index, ...(await findNeighbors(queries, index.id, from, limits)) }
      }),

    graph: () =>
      readOnly(async queries => {
        const index = await findActive(queries)
        if (!index) return null
        const { embedding, indexId, ...columns } = documentColumns()
        const rows = await queries.select(columns).from(documents).where(eq(documents.indexId, index.id))
        return { index, beliefs: rows.map(toBelief) }
      }),
  }
}

async function insert(queries: Queries, indexId: Id, space: VectorSpace, rows: IndexedDocument[]) {
  for (const { vector } of rows) {
    if (vector.length !== space.dimensions || !vector.every(Number.isFinite)) {
      throw invalid(`A vector does not belong to the space of generation ${indexId}`)
    }
  }
  for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) {
    const values = rows.slice(start, start + ROWS_PER_INSERT).map(row => ({
      indexId,
      beliefId: row.ref.belief_id,
      state: row.state,
      text: row.text,
      premises: row.premises,
      premiseIds: [...new Set(row.premises.map(premise => premise.belief_id))],
      sourceIds: row.sources,
      embedding: row.vector,
    }))
    // What a Belief says never changes, so a document that is there stays, with its state.
    await queries.insert(documents).values(values).onConflictDoNothing()
  }
}

async function findActive(queries: Queries, id?: Id): Promise<StoredIndex | null> {
  const which = id === undefined ? eq(indexes.active, true) : and(eq(indexes.active, true), eq(indexes.id, id))
  const [row] = await queries.select().from(indexes).where(which)
  return row && row.checkpoint !== null ? toIndex(row) : null
}

// Equal scores are common: trigram similarity is 1 for every text that holds the query. The limit cuts here, so the order of
// ties decides which candidates exist for everything after it. It is the rule of `byContent`. The database sorts bytes,
// because the order of its default collation depends on the installation.
const TIES = [sql`${documents.text} collate "C"`, sql`${documents.sourceIds} collate "C"`, documents.beliefId]

async function scored(queries: Queries, score: SQL, where: SQL, limit: number): Promise<Scored[]> {
  const rows = await queries
    .select({ beliefId: documents.beliefId, score: sql<number>`(${score})::float8` })
    .from(documents)
    .where(where)
    .orderBy(sql`2 desc`, ...TIES)
    .limit(limit)
  return rows.map(({ beliefId, score }) => ({ ref: { belief_id: beliefId }, score: Number(score) }))
}

// One hop along basis references from each starting Belief, in the order of the starting Beliefs.
async function findNeighbors(queries: Queries, indexId: Id, from: BeliefRef[], limits: ChannelLimits) {
  if (from.length === 0) return { neighbors: [], matched: false }
  const ids = from.map(ref => ref.belief_id)
  const inIndex = eq(documents.indexId, indexId)
  const starts = await queries
    .select({ beliefId: documents.beliefId, premiseIds: documents.premiseIds, sourceIds: documents.sourceIds })
    .from(documents)
    .where(and(inIndex, sql`${documents.beliefId} = any(${textArray(ids)})`))
  if (starts.length === 0) return { neighbors: [], matched: false }
  const premiseIds = starts.flatMap(start => start.premiseIds)
  const sourceIds = starts.flatMap(start => start.sourceIds)
  const linked = sql`(${documents.premiseIds} && ${textArray(ids)}
    or ${documents.beliefId} = any(${textArray(premiseIds)})
    or ${documents.sourceIds} && ${textArray(sourceIds)})`
  const { embedding, indexId: _, ...columns } = documentColumns()
  const rows = await queries.select(columns).from(documents).where(and(inIndex, stateFilter(limits), linked))
  const candidates = rows.map(toBelief)

  const found = new Map<Id, Neighbor & { order: number; candidate: IndexedBelief }>()
  from.forEach((via, position) => {
    const start = starts.find(row => row.beliefId === via.belief_id)
    if (!start) return
    for (const candidate of candidates) {
      if (candidate.ref.belief_id === via.belief_id) continue
      const relation = relationOf(candidate, via, start)
      if (!relation) continue
      const order = position * RELATION_ORDER.length + RELATION_ORDER.indexOf(relation)
      const known = found.get(candidate.ref.belief_id)
      if (!known || order < known.order) found.set(candidate.ref.belief_id, { ref: candidate.ref, via, relation, order, candidate })
    }
  })
  const neighbors = [...found.values()]
    .sort((a, b) => a.order - b.order || byContent(a.candidate, b.candidate))
    .slice(0, limits.limit)
    .map(({ ref, via, relation }) => ({ ref, via, relation }))
  return { neighbors, matched: true }
}

function relationOf(candidate: IndexedBelief, via: BeliefRef, start: { premiseIds: Id[]; sourceIds: Id[] }) {
  if (start.premiseIds.includes(candidate.ref.belief_id)) return NeighborRelation.Cites
  if (candidate.premises.some(premise => premise.belief_id === via.belief_id)) return NeighborRelation.CitedBy
  if (candidate.sources.some(source => start.sourceIds.includes(source))) return NeighborRelation.SharesSource
  return null
}

// Bound as one JSON parameter, because Drizzle would spread an array into a list of parameters.
const textArray = (values: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb))`

const stateFilter = ({ includeRetired }: ChannelLimits) =>
  includeRetired ? sql`true` : eq(documents.state, BeliefState.Active)

const documentColumns = () => ({
  indexId: documents.indexId,
  beliefId: documents.beliefId,
  state: documents.state,
  text: documents.text,
  premises: documents.premises,
  sourceIds: documents.sourceIds,
  embedding: documents.embedding,
})

function toBelief(row: { beliefId: Id; state: BeliefState; text: string; premises: BeliefRef[]; sourceIds: Id[] }): IndexedBelief {
  const { beliefId, state, text, premises, sourceIds } = row
  return { ref: { belief_id: beliefId }, state, text, premises, sources: sourceIds }
}

function toIndex(row: typeof indexes.$inferSelect): StoredIndex {
  const space = VectorSpace.safeParse(row.space)
  if (!space.success) throw new OperationError(OperationErrorCode.Misconfigured, `Generation ${row.id} has no valid vector space`)
  return { id: row.id, space: space.data, checkpoint: row.checkpoint, active: row.active }
}

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

