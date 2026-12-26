import { sql } from "drizzle-orm"
import { bigint, check, integer, pgTable } from "drizzle-orm/pg-core"
import type { BeliefRef, Id, OperationFailure } from "../../../../contracts"
import type { InvestigatingRole } from "../../../runtime/batches"
import type { ReviewRound } from "../../../runtime/candidates"
import type { DispatchState } from "../../../runtime/dispatch-store"
import { exactText, instant, jsonb } from "../columns"

// One row: the last commit that was read into the schedule. Migration 0003 inserts it.
export const dispatchCursor = pgTable(
  "dispatch_cursor",
  { id: integer().primaryKey(), watermark: bigint({ mode: "number" }).notNull() },
  table => [check("dispatch_cursor_one_row", sql`${table.id} = 1`)],
)

// One investigation or one final review each. A row without a role is from
// a time when only the Investigator had tasks. `claimable_at` is when a pending task may be claimed: at once, after a retry delay, or when
// the lease of its present `claim` runs out.
export const dispatches = pgTable("dispatches", {
  taskId: exactText("task_id").$type<Id>().primaryKey(),
  role: exactText().$type<InvestigatingRole>().notNull().default("investigator"),
  // Set for a final review, which has no Seeds.
  review: jsonb().$type<ReviewRound>(),
  seeds: jsonb().$type<BeliefRef[]>().notNull(),
  minWatermark: bigint("min_watermark", { mode: "number" }).notNull(),
  causes: jsonb().$type<Id[]>().notNull(),
  state: exactText().$type<DispatchState>().notNull(),
  attempts: integer().notNull(),
  claim: exactText().$type<Id>(),
  claimableAt: instant("claimable_at").notNull(),
  failure: jsonb().$type<OperationFailure>(),
})
