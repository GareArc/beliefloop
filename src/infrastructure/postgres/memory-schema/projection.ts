import { sql } from "drizzle-orm"
import { bigint, boolean, customType, foreignKey, index, integer, pgTable, primaryKey, uniqueIndex } from "drizzle-orm/pg-core"
import type { BeliefRef, BeliefState, VectorSpace } from "../../../../contracts"
import { exactText, jsonb } from "../columns"

// A plain float array, cast to pgvector's type when a search compares it. Generations of different spaces and dimensions
// share the table, and the table does not depend on the extension, which a readiness probe may find missing. Exact
// cosine search scans one generation, whose vectors all have the dimension of its space.
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "real[]",
  toDriver: value => `{${value.join(",")}}`,
  // Bun's driver returns a real[] as a Float32Array; text is the fallback of other drivers.
  fromDriver: value => {
    if (Array.isArray(value) || ArrayBuffer.isView(value)) return Array.from(value as ArrayLike<number>, Number)
    return JSON.parse(`[${String(value).slice(1, -1)}]`)
  },
})

// M3's derived index. Nothing here is canonical: it can be dropped and rebuilt from the Commit Log at any time.
// One row per generation. A generation belongs to one vector space and is null-checkpointed until its snapshot loads.
export const projectionIndexes = pgTable(
  "projection_indexes",
  {
    id: exactText().primaryKey(),
    space: jsonb().$type<VectorSpace>().notNull(),
    checkpoint: bigint({ mode: "number" }),
    active: boolean().notNull(),
  },
  table => [uniqueIndex("projection_indexes_one_active").on(table.active).where(sql`${table.active}`)],
)

// The current head of each Belief in one generation. `premises` and `sources` are the references of its basis.
export const projectionDocuments = pgTable(
  "projection_documents",
  {
    indexId: exactText("index_id").notNull(),
    beliefId: exactText("belief_id").notNull(),
    revision: integer().notNull(),
    state: exactText().$type<BeliefState>().notNull(),
    text: exactText().notNull(),
    premises: jsonb().$type<BeliefRef[]>().notNull(),
    premiseIds: exactText("premise_ids").array().notNull(),
    sourceIds: exactText("source_ids").array().notNull(),
    embedding: vector().notNull(),
  },
  table => [
    primaryKey({ name: "projection_documents_pk", columns: [table.indexId, table.beliefId] }),
    foreignKey({ name: "projection_documents_index_fk", columns: [table.indexId], foreignColumns: [projectionIndexes.id] })
      .onDelete("cascade"),
    index("projection_documents_premise_ids").using("gin", table.premiseIds),
    index("projection_documents_source_ids").using("gin", table.sourceIds),
  ],
)
