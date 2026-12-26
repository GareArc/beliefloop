import { type SQL, sql } from "drizzle-orm"
import type { ModelPurpose, ModelUsage, RunKind } from "../../../contracts"
import { TraceEventName } from "../../../contracts"
import type { Measured, MeasuredCalls, ModelCallRecords } from "../../application/models"
import { LOCAL_MODEL_PREFIX } from "../../modules/models"
import { REVIEW_TASK_PREFIX } from "../../runtime/candidates"
import type { Database } from "./database"
import { translated } from "./errors"
import { traceEvents, traceRuns } from "./schema/trace"

const literal = (text: string) => sql.raw(`'${text.replaceAll("'", "''")}'`)
export const isEvent = (event: SQL, name: TraceEventName) => sql`${event}.name = ${literal(name)}`
// A review is left out of every number, because it would tell that there is a private candidate.
export const isNoReview = (taskId: SQL) => sql`${taskId} not like ${literal(`${REVIEW_TASK_PREFIX}%`)}`

// The call of a tool has no `model` of its own, whatever its input and output say.
export const isModelStart = (event: SQL) => sql`${isEvent(event, TraceEventName.CallStarted)} and jsonb_typeof(${event}.facts -> 'model' -> 'profile') = 'string'`
export const isModelEnd = (event: SQL) => sql`${isEvent(event, TraceEventName.CallEnded)} and jsonb_typeof(${event}.facts -> 'model') = 'object'`

// The common table expressions behind every number about usage. `model_calls` has one row for each physical call that
// started from `from` on and before `to`, whichever run and attempt made it, with the model that answered. Of an event that
// was recorded twice, the first one counts. What a record leaves out is null, and never 0.
export const modelCallsIn = (from: string, to: string): SQL => sql`
  asked as materialized (
    select distinct on (e.run_id, e.facts ->> 'callId') e.run_id, e.facts ->> 'callId' as call_id, e.timestamp as started_at, r.task_id, e.facts -> 'model' as model
    from ${traceEvents} e join ${traceRuns} r on r.run_id = e.run_id
    where ${isModelStart(sql`e`)} and e.timestamp >= ${from}::timestamptz and e.timestamp < ${to}::timestamptz and ${isNoReview(sql`r.task_id`)}
    order by e.run_id, e.facts ->> 'callId', e.sequence
  ),
  answered as materialized (
    select distinct on (e.run_id, e.facts ->> 'callId') e.run_id, e.facts ->> 'callId' as call_id, e.facts -> 'model' as model, jsonb_typeof(e.facts -> 'failure') = 'object' as has_failure
    from (select distinct run_id from asked) as runs join ${traceEvents} e on e.run_id = runs.run_id
    where ${isModelEnd(sql`e`)}
    order by e.run_id, e.facts ->> 'callId', e.sequence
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
  type Row = MeasureRow & { day: string; role: RunKind | null; profile: string; model: string; purpose: ModelPurpose | null }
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
