import { and, eq, ne, type SQL, sql } from "drizzle-orm"
import {
  type BeliefRef,
  BeliefState,
  currentState,
  type Id,
  OperationError,
  OperationErrorCode,
  VectorSpace,
} from "../../../contracts"
import {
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
import { projectionDocuments as documents, projectionIndexes as indexes } from "./memory-schema/projection"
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

    load: ({ id, space }, at, loaded) =>
      database.transaction(async queries => {
        await queries.insert(indexes).values({ id, space, checkpoint: null, active: false }).onConflictDoNothing()
        const [row] = await queries.select().from(indexes).where(eq(indexes.id, id)).for("update")
        if (row!.checkpoint !== null) return false
        await insert(queries, id, toIndex(row!).space, loaded)
        await queries.update(indexes).set({ checkpoint: at }).where(eq(indexes.id, id))
        return true
      }),

    apply: (indexId, from, to, applied) =>
      database.transaction(async queries => {
        const moved = await queries
          .update(indexes)
          .set({ checkpoint: to })
          .where(and(eq(indexes.id, indexId), eq(indexes.checkpoint, from)))
          .returning()
        if (moved.length === 0) return false
        await insert(queries, indexId, toIndex(moved[0]!).space, applied)
        return true
      }),

    activate: indexId =>
      database.transaction(async queries => {
        await queries.delete(indexes).where(ne(indexes.id, indexId))
        const switched = await queries.update(indexes).set({ active: true }).where(eq(indexes.id, indexId)).returning()
        if (switched.length === 0) throw invalid(`There is no index generation ${indexId}`)
      }),

    drop: indexId => translated(async () => void (await db.delete(indexes).where(eq(indexes.id, indexId)))),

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
      revision: row.ref.revision,
      state: row.state,
      text: row.text,
      premises: row.premises,
      premiseIds: [...new Set(row.premises.map(premise => premise.belief_id))],
      sourceIds: row.sources,
      embedding: row.vector,
    }))
    const replace = (column: string) => sql.raw(`excluded.${column}`)
    await queries
      .insert(documents)
      .values(values)
      .onConflictDoUpdate({
        target: [documents.indexId, documents.beliefId],
        set: {
          revision: replace("revision"),
          state: replace("state"),
          text: replace("text"),
          premises: replace("premises"),
          premiseIds: replace("premise_ids"),
          sourceIds: replace("source_ids"),
          embedding: replace("embedding"),
        },
        // A redelivered or older revision never replaces a newer one.
        setWhere: sql`${documents.revision} < excluded.revision`,
      })
  }
}

async function findActive(queries: Queries, id?: Id): Promise<StoredIndex | null> {
  const which = id === undefined ? eq(indexes.active, true) : and(eq(indexes.active, true), eq(indexes.id, id))
  const [row] = await queries.select().from(indexes).where(which)
  return row && row.checkpoint !== null ? toIndex(row) : null
}

async function scored(queries: Queries, score: SQL, where: SQL, limit: number): Promise<Scored[]> {
  const rows = await queries
    .select({ beliefId: documents.beliefId, revision: documents.revision, score: sql<number>`(${score})::float8` })
    .from(documents)
    .where(where)
    .orderBy(sql`3 desc`, documents.beliefId)
    .limit(limit)
  return rows.map(({ beliefId, revision, score }) => ({ ref: { belief_id: beliefId, revision }, score: Number(score) }))
}

// One hop along basis references from each starting Belief, in the order of the starting Beliefs.
async function findNeighbors(queries: Queries, indexId: Id, from: BeliefRef[], limits: ChannelLimits) {
  if (from.length === 0) return { neighbors: [], matched: false }
  const ids = from.map(ref => ref.belief_id)
  const inIndex = eq(documents.indexId, indexId)
  const rowsById = await queries
    .select({ beliefId: documents.beliefId, revision: documents.revision, premiseIds: documents.premiseIds, sourceIds: documents.sourceIds })
    .from(documents)
    .where(and(inIndex, sql`${documents.beliefId} = any(${textArray(ids)})`))
  const starts = rowsById.filter(row => from.some(ref => row.beliefId === ref.belief_id && row.revision === ref.revision))
  if (!starts.length) return { neighbors: [], matched: false }
  const premiseIds = starts.flatMap(start => start.premiseIds)
  const sourceIds = starts.flatMap(start => start.sourceIds)
  const linked = sql`(${documents.premiseIds} && ${textArray(ids)}
    or ${documents.beliefId} = any(${textArray(premiseIds)})
    or ${documents.sourceIds} && ${textArray(sourceIds)})`
  const { embedding, indexId: _, ...columns } = documentColumns()
  const rows = await queries.select(columns).from(documents).where(and(inIndex, stateFilter(limits), linked))
  const candidates = rows.map(toBelief)

  const found = new Map<Id, Neighbor & { order: number }>()
  from.forEach((via, position) => {
    const start = starts.find(row => row.beliefId === via.belief_id && row.revision === via.revision)
    if (!start) return
    for (const candidate of candidates) {
      if (candidate.ref.belief_id === via.belief_id) continue
      const relation = relationOf(candidate, via, start)
      if (!relation) continue
      const order = position * RELATION_ORDER.length + RELATION_ORDER.indexOf(relation)
      const known = found.get(candidate.ref.belief_id)
      if (!known || order < known.order) found.set(candidate.ref.belief_id, { ref: candidate.ref, via, relation, order })
    }
  })
  const neighbors = [...found.values()]
    .sort((a, b) => a.order - b.order || a.ref.belief_id.localeCompare(b.ref.belief_id))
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
  includeRetired ? sql`true` : ne(documents.state, BeliefState.Retired)

const documentColumns = () => ({
  indexId: documents.indexId,
  beliefId: documents.beliefId,
  revision: documents.revision,
  state: documents.state,
  text: documents.text,
  premises: documents.premises,
  sourceIds: documents.sourceIds,
  embedding: documents.embedding,
})

function toBelief(row: { beliefId: Id; revision: number; state: string; text: string; premises: BeliefRef[]; sourceIds: Id[] }) {
  const { beliefId, revision, state, text, premises, sourceIds } = row
  // A document that was indexed before version 0.6 stays as it is until its Belief changes or the index is rebuilt.
  return { ref: { belief_id: beliefId, revision }, state: currentState(state), text, premises, sources: sourceIds }
}

function toIndex(row: typeof indexes.$inferSelect): StoredIndex {
  const space = VectorSpace.safeParse(row.space)
  if (!space.success) throw new OperationError(OperationErrorCode.Misconfigured, `Generation ${row.id} has no valid vector space`)
  return { id: row.id, space: space.data, checkpoint: row.checkpoint, active: row.active }
}

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

