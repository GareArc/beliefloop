import { type SQL, sql } from "drizzle-orm"
import { foreignKey, index, integer, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { Id, JsonValue, TraceRef } from "@beliefloop/contracts"
import { exactText, instant, json, jsonb } from "../../columns"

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

// What is counted about an event: a call without its input and output, and the end of a run, both without the message of a
// failure. PostgreSQL derives it once, when the event is written, so it can neither be missing nor differ from the event, and
// no query has to unpack a payload.
// `jsonb` refuses a NUL and half of a surrogate pair, which a payload may hold as an escape. No fact holds one, so each becomes
// a question mark. Escaped backslashes are spelled another way first. Then every backslash that is left begins an escape, and
// text that only looks like one stays text.
const readable = (data: SQL) => sql`regexp_replace(replace(${data}::text, '\\\\', '\\u005c'), '\\\\u(0000|d[89a-f][0-9a-f]{2})', '?', 'gi')::jsonb`
const factsOf = (name: SQL, data: SQL) => sql`case when ${name} in ('call.started', 'call.ended', 'run.ended') and json_typeof(${data}) = 'object' then (${readable(data)} - '{input,output}'::text[]) #- '{failure,message}' end`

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
    facts: jsonb().generatedAlwaysAs((): SQL => factsOf(sql`${traceEvents.name}`, sql`${traceEvents.data}`)),
  },
  table => [
    primaryKey({ name: "trace_events_pk", columns: [table.runId, table.sequence] }),
    unique(ONE_DECISION_PER_OPERATION).on(table.decidesOperation),
    foreignKey({ name: "trace_events_run_fk", columns: [table.runId], foreignColumns: [traceRuns.runId] }),
    // For the status of the system, which many screens ask for every few seconds: the last calls, and the last recorded
    // judgments. A query has to repeat the condition word for word. No index may look inside `data`: PostgreSQL refuses to
    // take a payload apart that holds a NUL character, and the event could not be written. `facts` can be read.
    index("trace_events_calls").on(table.timestamp).where(sql`${table.name} = 'call.ended'`),
    index("trace_events_judgments").on(table.timestamp).where(sql`${table.decidesOperation} is not null`),
  ],
)
