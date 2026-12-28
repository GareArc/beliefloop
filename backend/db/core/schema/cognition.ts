import { sql } from "drizzle-orm"
import { bigint, check, foreignKey, index, integer, pgTable, unique } from "drizzle-orm/pg-core"
import type { ActorKind, Basis, BeliefKind, Confidence, Id } from "@beliefloop/contracts"
import { bytes, exactText, instant, jsonb } from "../../columns"

// One row. Every writer locks it first, so commits happen in watermark order. The baseline migration inserts it.
export const beliefSpace = pgTable(
  "belief_space",
  { id: integer().primaryKey(), watermark: bigint({ mode: "number" }).notNull() },
  table => [check("belief_space_one_row", sql`${table.id} = 1`)],
)

export const sources = pgTable("sources", {
  id: exactText().primaryKey(),
  mediaType: exactText("media_type").notNull(),
  contentHash: exactText("content_hash").notNull(),
  capturedAt: instant("captured_at").notNull(),
  originLocation: exactText("origin_location").notNull(),
  originVersion: exactText("origin_version"),
  coverage: exactText().notNull(),
  bytes: bytes().notNull(),
})

// Both the ordered log and the record that deduplicates operations. An operation has exactly one commit.
export const commits = pgTable(
  "commits",
  {
    watermark: bigint({ mode: "number" }).primaryKey(),
    operationId: exactText("operation_id").notNull(),
    requestFingerprint: exactText("request_fingerprint").notNull(),
    actorKind: exactText("actor_kind").$type<ActorKind>().notNull(),
    actorId: exactText("actor_id").notNull(),
    causes: jsonb().$type<Id[]>().notNull(),
  },
  table => [unique("commits_operation_id_unique").on(table.operationId)],
)

// One row for each Belief, for good. The first columns are written once, at the creation. The last ones are empty until the
// one retirement and are written once as well. A trigger of the baseline migration refuses every other change, so not even
// a wrong statement can reword a Belief, retire it twice or bring it back. `position` is the index of the mutation in its
// commit.
export const beliefs = pgTable(
  "beliefs",
  {
    id: exactText().$type<Id>().primaryKey(),
    createdWatermark: bigint("created_watermark", { mode: "number" }).notNull(),
    createdPosition: integer("created_position").notNull(),
    createdAt: instant("created_at").notNull(),
    subject: exactText().notNull(),
    aspect: exactText().notNull(),
    claim: exactText().notNull(),
    scope: exactText().notNull(),
    kind: exactText().$type<BeliefKind>().notNull(),
    confidence: exactText().$type<Confidence>().notNull(),
    basis: jsonb().$type<Basis>().notNull(),
    retiredWatermark: bigint("retired_watermark", { mode: "number" }),
    retiredPosition: integer("retired_position"),
    retiredAt: instant("retired_at"),
    retirementReason: exactText("retirement_reason"),
    replacedBy: exactText("replaced_by").$type<Id>(),
  },
  table => [
    unique("beliefs_created_unique").on(table.createdWatermark, table.createdPosition),
    unique("beliefs_retired_unique").on(table.retiredWatermark, table.retiredPosition),
    foreignKey({ name: "beliefs_created_fk", columns: [table.createdWatermark], foreignColumns: [commits.watermark] }),
    foreignKey({ name: "beliefs_retired_fk", columns: [table.retiredWatermark], foreignColumns: [commits.watermark] }),
    foreignKey({ name: "beliefs_replaced_by_fk", columns: [table.replacedBy], foreignColumns: [table.id] }),
    index("beliefs_replaced_by_index").on(table.replacedBy),
    check(
      "beliefs_retirement_whole",
      sql`num_nonnulls(${table.retiredWatermark}, ${table.retiredPosition}, ${table.retiredAt}, ${table.retirementReason}) in (0, 4) and (${table.replacedBy} is null or ${table.retiredWatermark} is not null)`,
    ),
    check("beliefs_retired_later", sql`${table.retiredWatermark} > ${table.createdWatermark}`),
    check("beliefs_replaced_by_other", sql`${table.replacedBy} <> ${table.id}`),
  ],
)
