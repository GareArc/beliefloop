import { sql } from "drizzle-orm"
import { bigint, index, integer, pgTable, primaryKey } from "drizzle-orm/pg-core"
import type { BeliefRef, Id } from "../../../../contracts"
import type { InvestigatingRole, SeedOrigin } from "../../../runtime/batches"
import type { CandidateState } from "../../../runtime/candidates"
import { exactText, instant, jsonb } from "../columns"

// One row per Seed and role: it waits until a task starts it, and then it is the record of what the start took from the
// allowance of its period. Exploration adds a row that has started already.
export const seeds = pgTable(
  "seeds",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    beliefId: exactText("belief_id").$type<Id>().notNull(),
    revision: integer().notNull(),
    role: exactText().$type<InvestigatingRole>().notNull(),
    origin: exactText().$type<SeedOrigin>().notNull(),
    // The operation that created the Belief, and the place of the Belief in the feed. Null for exploration.
    cause: exactText().$type<Id>(),
    watermark: bigint({ mode: "number" }),
    position: integer(),
    recordedAt: instant("recorded_at"),
    startedAt: instant("started_at"),
    taskId: exactText("task_id").$type<Id>(),
  },
  table => [
    index("seeds_waiting").on(table.watermark, table.position).where(sql`${table.startedAt} is null`),
    index("seeds_started").on(table.startedAt),
  ],
)

// One private candidate per recorded question. `quiet_until` is when a waiting one may be reviewed.
export const candidates = pgTable(
  "candidates",
  {
    operationId: exactText("operation_id").$type<Id>().notNull(),
    resultIndex: integer("result_index").notNull(),
    outputIndex: integer("output_index").notNull(),
    dependencies: jsonb().$type<BeliefRef[]>().notNull(),
    state: exactText().$type<CandidateState>().notNull(),
    round: integer().notNull(),
    quietUntil: instant("quiet_until").notNull(),
    ticketId: exactText("ticket_id").$type<Id>(),
    reason: exactText(),
  },
  table => [primaryKey({ columns: [table.operationId, table.resultIndex, table.outputIndex] })],
)
