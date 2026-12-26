import { type SQL, sql } from "drizzle-orm"
import type { ActorKind, ModelPurpose, ModelUsage } from "../../../contracts"
import { TraceEventName } from "../../../contracts"
import type { Measured, MeasuredCalls, ModelCallRecords } from "../../application/models"
import { LOCAL_MODEL_PREFIX } from "../../modules/models"
import { REVIEW_TASK_PREFIX } from "../../runtime/candidates"
import type { Database } from "./database"
import { translated } from "./errors"
import { traceEvents, traceRuns } from "./schema/trace"

// What the recorder writes last into a model call. Text inside of a payload escapes its quotes, so it cannot look like this.
const MODEL_FIELD = `,"model":`
const MODEL_KEY = `${MODEL_FIELD}{"model":`
// Nearly always holds the whole of it. A payload can hold a document, and only one with longer names is searched whole.
const TAIL = 1_000
// Longer than any ID of a call.
const HEAD = 2_000
const NO_FAILURE = `"failure":null`

const literal = (text: string) => sql.raw(`'${text.replaceAll("'", "''")}'`)
export const isEvent = (event: SQL, name: TraceEventName) => sql`${event}.name = ${literal(name)}`
// A review is left out of every number, because it would tell that there is a private candidate.
export const isNoReview = (taskId: SQL) => sql`${taskId} not like ${literal(`${REVIEW_TASK_PREFIX}%`)}`

// The accounting part and the ID of each call that `events` finds, which selects `run_id`, `sequence`, `timestamp`, `task_id`
// and `data` of an event. PostgreSQL cannot decode every payload, see `trace_events`, but it can decode this part, because
// no name in it holds a NUL. The call of a tool can hold the same words. What is cut out of it is no such part.
// Each step is a table of its own with `offset 0`, so a payload is unpacked once. As lateral joins, PostgreSQL would keep
// whole payloads in memory to look them up again.
const accountedIn = (events: SQL) => sql`(
  select run_id, sequence, timestamp, task_id, call_id, has_failure, case when pg_input_is_valid(part, 'jsonb') then part::jsonb end as model
  from (
    select *, substr(tail, begins + ${MODEL_FIELD.length}::int, length(tail) - begins - ${MODEL_FIELD.length}::int) as part,
      right(left(tail, begins - 1), ${NO_FAILURE.length}::int) <> ${literal(NO_FAILURE)} as has_failure
    from (
      select *, length(tail) - strpos(reverse(tail), reverse(${literal(MODEL_KEY)})) - ${MODEL_KEY.length}::int + 2 as begins
      from (
        select run_id, sequence, timestamp, task_id, substring(left(body, ${HEAD}::int) from ${literal(String.raw`^\{"callId":("(?:[^"\\]|\\.)*")`)}) as call_id,
          case when strpos(right(body, ${TAIL}::int), ${literal(MODEL_KEY)}) > 0 then right(body, ${TAIL}::int) when strpos(body, ${literal(MODEL_KEY)}) > 0 then body end as tail
        from (select run_id, sequence, timestamp, task_id, data::text as body from (${events}) as events offset 0) as payloads offset 0
      ) as ends where tail is not null offset 0
    ) as places offset 0
  ) as parts offset 0
)`

// The common table expressions behind every number about usage. `model_calls` has one row for each physical call that
// started from `from` on and before `to`, whichever run and attempt made it, with the model that answered. Of an event that
// was recorded twice, the first one counts.
export const modelCallsIn = (from: string, to: string): SQL => sql`
  asked as materialized (
    select distinct on (run_id, call_id) run_id, call_id, timestamp as started_at, task_id, model
    from ${accountedIn(sql`
      select e.run_id, e.sequence, e.timestamp, r.task_id, e.data from ${traceEvents} e join ${traceRuns} r on r.run_id = e.run_id
      where ${isEvent(sql`e`, TraceEventName.CallStarted)} and e.timestamp >= ${from}::timestamptz and e.timestamp < ${to}::timestamptz and ${isNoReview(sql`r.task_id`)}
    `)} as starts
    where jsonb_typeof(model -> 'profile') = 'string'
    order by run_id, call_id, sequence
  ),
  answered as materialized (
    select distinct on (run_id, call_id) run_id, call_id, model, has_failure
    from ${accountedIn(sql`
      select e.run_id, e.sequence, e.timestamp, runs.task_id, e.data
      from (select distinct run_id, task_id from asked) as runs join ${traceEvents} e on e.run_id = runs.run_id and ${isEvent(sql`e`, TraceEventName.CallEnded)}
    `)} as answers
    where jsonb_typeof(model -> 'usage') in ('object', 'null')
    order by run_id, call_id, sequence
  ),
  model_calls as materialized (
    select
      asked.task_id, asked.started_at,
      begun.data -> 'invocation' -> 'actor' ->> 'kind' as role, begun.data -> 'invocation' -> 'actor' ->> 'id' as actor_id,
      begun.data -> 'invocation' -> 'causes' as causes,
      asked.model ->> 'profile' as profile, asked.model ->> 'purpose' as purpose,
      coalesce(answered.model, asked.model) ->> 'model' as model,
      answered.run_id is not null as has_ended, coalesce(answered.has_failure, false) as has_failed,
      (answered.model -> 'usage' ->> 'inputTokens')::numeric as input_tokens,
      (answered.model -> 'usage' ->> 'cachedInputTokens')::numeric as cached_input_tokens,
      (answered.model -> 'usage' ->> 'outputTokens')::numeric as output_tokens,
      (answered.model -> 'usage' ->> 'reasoningTokens')::numeric as reasoning_tokens,
      (answered.model -> 'usage' ->> 'totalTokens')::numeric as total_tokens,
      -- Nobody charges for what this machine did, whatever it did not count.
      case when starts_with(coalesce(answered.model, asked.model) ->> 'model', ${literal(LOCAL_MODEL_PREFIX)}) then 0 else (answered.model ->> 'estimatedCost')::numeric end as cost
    from asked
    left join answered on answered.run_id = asked.run_id and answered.call_id = asked.call_id
    left join ${traceEvents} begun on begun.run_id = asked.run_id and begun.sequence = 0 and ${isEvent(sql`begun`, TraceEventName.RunStarted)}
  )`

const COUNTED = { inputTokens: "input_tokens", cachedInputTokens: "cached_input_tokens", outputTokens: "output_tokens", reasoningTokens: "reasoning_tokens", totalTokens: "total_tokens", estimatedCostUsd: "cost" } as const satisfies Record<keyof ModelUsage | "estimatedCostUsd", string>
type Counted = keyof typeof COUNTED

// The columns that add up a group of `model_calls`, also one that an outer join left without any. `measuredFrom` reads them.
export const MEASURES: SQL = sql.raw(
  [
    "count(task_id)::int as calls",
    "(count(*) filter (where has_failed))::int as failed",
    "(count(*) filter (where not has_ended))::int as unfinished",
    ...Object.values(COUNTED).flatMap(column => [`sum(${column})::float8 as ${column}`, `(count(task_id) - count(${column}))::int as ${column}_unknown`]),
  ].join(", "),
)
export type MeasureRow = Record<"calls" | "failed" | "unfinished", number> & Record<(typeof COUNTED)[Counted], number | null> & Record<`${(typeof COUNTED)[Counted]}_unknown`, number>

export function measuredFrom(row: MeasureRow): MeasuredCalls {
  const { calls, failed, unfinished } = row
  // A group without any call has no sum, and its 0 is known.
  const measured = Object.entries(COUNTED).map(([name, column]): [string, Measured] => [name, { known: calls === 0 ? 0 : row[column], unknownCalls: row[`${column}_unknown`] }])
  return { calls, failed, unfinished, ...(Object.fromEntries(measured) as Record<Counted, Measured>) }
}

export function createModelCallRecords({ db }: Pick<Database, "db">): ModelCallRecords {
  type Row = MeasureRow & { day: string; role: ActorKind | null; profile: string; model: string; purpose: ModelPurpose | null }
  return {
    async linesBetween(from, end) {
      const rows = await translated(() =>
        db.execute<Row>(sql`
          with ${modelCallsIn(from.toISOString(), end.toISOString())}
          select to_char(started_at at time zone 'UTC', 'YYYY-MM-DD') as day, role, profile, model, purpose, ${MEASURES}
          from model_calls group by 1, 2, 3, 4, 5
        `),
      )
      return ([...rows] as Row[]).map(row => ({ day: row.day, role: row.role, profile: row.profile, model: row.model, purpose: row.purpose, ...measuredFrom(row) }))
    },
  }
}
