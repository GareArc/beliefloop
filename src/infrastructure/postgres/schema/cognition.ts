import { sql } from "drizzle-orm"
import { bigint, check, foreignKey, integer, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { ActorKind, Basis, BeliefKind, BeliefRef, Confidence, Id } from "../../../../contracts"
import { bytes, exactText, instant, jsonb } from "../columns"

// One row. Every writer locks it first, so commits happen in watermark order. Migration 0001 inserts it.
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

// `position` is the index of the mutation in its commit. Rows are never rewritten, so `state` still holds "open" or
// "held" in a row from before version 0.6, and a reader maps it. Migration 0004 lets new rows say only "active" or
// "retired", with a constraint that does not check the old rows. Drizzle cannot express that, so it stands only there.
export const beliefRevisions = pgTable(
  "belief_revisions",
  {
    beliefId: exactText("belief_id").notNull(),
    revision: integer().notNull(),
    watermark: bigint({ mode: "number" }).notNull(),
    position: integer().notNull(),
    subject: exactText().notNull(),
    aspect: exactText().notNull(),
    claim: exactText().notNull(),
    scope: exactText().notNull(),
    kind: exactText().$type<BeliefKind>().notNull(),
    state: exactText().notNull(),
    confidence: exactText().$type<Confidence>().notNull(),
    basis: jsonb().$type<Basis>().notNull(),
    retirementReason: exactText("retirement_reason"),
    replacedBy: jsonb("replaced_by").$type<BeliefRef>(),
    recordedAt: instant("recorded_at").notNull(),
  },
  table => [
    primaryKey({ name: "belief_revisions_pk", columns: [table.beliefId, table.revision] }),
    unique("belief_revisions_commit_position_unique").on(table.watermark, table.position),
    foreignKey({
      name: "belief_revisions_commit_fk",
      columns: [table.watermark],
      foreignColumns: [commits.watermark],
    }),
  ],
)

export const beliefHeads = pgTable(
  "belief_heads",
  { beliefId: exactText("belief_id").primaryKey(), revision: integer().notNull() },
  table => [
    foreignKey({
      name: "belief_heads_revision_fk",
      columns: [table.beliefId, table.revision],
      foreignColumns: [beliefRevisions.beliefId, beliefRevisions.revision],
    }),
  ],
)
