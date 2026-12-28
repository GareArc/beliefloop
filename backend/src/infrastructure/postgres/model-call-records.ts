import { type SQL, sql } from "drizzle-orm"
import type { ModelPurpose, ModelUsage, RunKind } from "@beliefloop/contracts"
import { TraceEventName } from "@beliefloop/contracts"
import type { Measured, MeasuredCalls, ModelCallRecords } from "../../application/models"
import { LOCAL_MODEL_PREFIX } from "../../modules/models"
import { REVIEW_TASK_PREFIX } from "../../runtime/candidates"
import type { Database } from "./database"
import { translated } from "./errors"
import { traceEvents, traceRuns } from "../../../db/core/schema/trace"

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
// `paired` brings the begin and the end of a call together by grouping, never by a join. PostgreSQL cannot tell how many calls
// there are, takes them for one as soon as it reuses a plan, and would then compare every begin with every end.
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
    where ${isModelEnd(sql`e`)} and e.facts ->> 'callId' is not null
    order by e.run_id, e.facts ->> 'callId', e.sequence
  ),
  paired as (
    select run_id, max(task_id) as task_id, max(started_at) as started_at, bool_or(is_end) as has_ended, coalesce(bool_or(has_failure), false) as has_failed,
      (array_agg(model) filter (where not is_end))[1] as asked, (array_agg(model) filter (where is_end))[1] as answered
    from (
      select run_id, call_id, false as is_end, task_id, started_at, model, null::boolean as has_failure from asked
      union all select run_id, call_id, true, null, null, model, has_failure from answered
    ) as sides
    group by run_id, call_id having not bool_and(is_end)
  ),
  model_calls as materialized (
    select
      paired.task_id, paired.started_at,
      begun.data -> 'invocation' -> 'actor' ->> 'kind' as role, begun.data -> 'invocation' -> 'actor' ->> 'id' as actor_id,
      begun.data -> 'invocation' -> 'causes' as causes,
      paired.asked ->> 'profile' as profile, paired.asked ->> 'purpose' as purpose,
      coalesce(paired.answered, paired.asked) ->> 'model' as model,
      paired.has_ended, paired.has_failed,
      (paired.answered -> 'usage' ->> 'inputTokens')::numeric as input_tokens,
      (paired.answered -> 'usage' ->> 'cachedInputTokens')::numeric as cached_input_tokens,
      (paired.answered -> 'usage' ->> 'outputTokens')::numeric as output_tokens,
      (paired.answered -> 'usage' ->> 'reasoningTokens')::numeric as reasoning_tokens,
      (paired.answered -> 'usage' ->> 'totalTokens')::numeric as total_tokens,
      -- Nobody charges for what this machine did, whatever it did not count.
      case when starts_with(coalesce(paired.answered, paired.asked) ->> 'model', ${literal(LOCAL_MODEL_PREFIX)}) then 0 else (paired.answered ->> 'estimatedCost')::numeric end as cost,
      case when starts_with(coalesce(paired.answered, paired.asked) ->> 'model', ${literal(LOCAL_MODEL_PREFIX)}) then 0 else (paired.answered ->> 'reportedCost')::numeric end as reported_cost
    from paired
    left join ${traceEvents} begun on begun.run_id = paired.run_id and begun.sequence = 0 and ${isEvent(sql`begun`, TraceEventName.RunStarted)}
  )`

const COUNTED = { inputTokens: "input_tokens", cachedInputTokens: "cached_input_tokens", outputTokens: "output_tokens", reasoningTokens: "reasoning_tokens", totalTokens: "total_tokens", estimatedCostUsd: "cost", reportedCostUsd: "reported_cost" } as const satisfies Record<keyof ModelUsage | "estimatedCostUsd" | "reportedCostUsd", string>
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
