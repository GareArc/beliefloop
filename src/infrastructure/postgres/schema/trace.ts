import { foreignKey, index, integer, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { Id, JsonValue, TraceRef } from "../../../../contracts"
import { exactText, instant, json } from "../columns"

// One attempt of the operation `task_id`. Every append locks this row, so `next_sequence` never repeats.
export const traceRuns = pgTable(
  "trace_runs",
  {
    runId: exactText("run_id").$type<Id>().primaryKey(),
    taskId: exactText("task_id").$type<Id>().notNull(),
    nextSequence: integer("next_sequence").notNull(),
  },
  table => [index("trace_runs_task_id_index").on(table.taskId)],
)

export const ONE_DECISION_PER_OPERATION = "trace_events_decides_operation_unique"

// `decides_operation` is set only on a recorded judgment. The event and its lookup by operation are one row, so neither
// can exist without the other. Nothing here refers to a canonical table, because a trace may name what does not exist.
export const traceEvents = pgTable(
  "trace_events",
  {
    runId: exactText("run_id").$type<Id>().notNull(),
    sequence: integer().notNull(),
    timestamp: instant().notNull(),
    name: exactText().notNull(),
    links: json().$type<TraceRef[]>().notNull(),
    data: json().$type<JsonValue>().notNull(),
    decidesOperation: exactText("decides_operation").$type<Id>(),
  },
  table => [
    primaryKey({ name: "trace_events_pk", columns: [table.runId, table.sequence] }),
    unique(ONE_DECISION_PER_OPERATION).on(table.decidesOperation),
    foreignKey({ name: "trace_events_run_fk", columns: [table.runId], foreignColumns: [traceRuns.runId] }),
  ],
)
