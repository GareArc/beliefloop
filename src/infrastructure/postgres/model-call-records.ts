import { and, asc, eq, gte, lt, notLike, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { z } from "zod"
import { ActorKind, ModelAttempt, ModelCharge, TRACE_EVENT_DATA, TraceEventName } from "../../../contracts"
import type { ModelCallRecords, RecordedModelCall } from "../../application/models"
import { REVIEW_TASK_PREFIX } from "../../runtime/candidates"
import type { Database } from "./database"
import { translated } from "./errors"
import { traceEvents, traceRuns } from "./schema/trace"

const { CallStarted, CallEnded, RunStarted } = TraceEventName
// Longer than any call can take, because the deadline of a run ends it.
const LONGEST_CALL_MS = 60 * 60_000
// What the recorder writes last into a model call. Text inside of a payload escapes its quotes, so it cannot look like this.
const MODEL_KEY = `"model":{"model":`
const TAIL = 1_000

// A payload can hold a whole document, so only its ends are fetched. A payload that does not fit this is fetched whole.
const tailOf = (tail: string) => {
  const at = tail.lastIndexOf(`,${MODEL_KEY}`)
  if (at < 0) return null
  try {
    return { model: JSON.parse(tail.slice(at + `,"model":`.length, -1)) as unknown, hasFailed: !tail.slice(0, at).endsWith(`"failure":null`) }
  } catch {
    return null
  }
}

const Role = z.enum(ActorKind)
// The first event of a run, which names its actor.
const starts = alias(traceEvents, "starts")

// Reads the model calls from Trace. A review is left out, because its calls would tell that there is a private candidate.
export function createModelCallRecords({ db }: Pick<Database, "db">): ModelCallRecords {
  async function wholeOf(runId: string, sequence: number) {
    const [row] = await translated(() => db.select({ data: traceEvents.data }).from(traceEvents).where(and(eq(traceEvents.runId, runId), eq(traceEvents.sequence, sequence))))
    return row!.data
  }

  return {
    async startedBetween(from, end) {
      const text = sql`${traceEvents.data}::text`
      const rows = await translated(() =>
        db
          .select({
            runId: traceEvents.runId,
            sequence: traceEvents.sequence,
            name: traceEvents.name,
            at: traceEvents.timestamp,
            role: sql<string | null>`${starts.data} -> 'invocation' -> 'actor' ->> 'kind'`,
            head: sql<string>`left(${text}, 200)`,
            tail: sql<string>`right(${text}, ${TAIL}::int)`,
          })
          .from(traceEvents)
          .innerJoin(traceRuns, eq(traceRuns.runId, traceEvents.runId))
          .leftJoin(starts, and(eq(starts.runId, traceEvents.runId), eq(starts.sequence, 0), eq(starts.name, RunStarted)))
          .where(
            and(
              gte(traceEvents.timestamp, from.toISOString()),
              or(
                and(eq(traceEvents.name, CallStarted), lt(traceEvents.timestamp, end.toISOString())),
                and(eq(traceEvents.name, CallEnded), lt(traceEvents.timestamp, new Date(end.getTime() + LONGEST_CALL_MS).toISOString())),
              ),
              notLike(traceRuns.taskId, `${REVIEW_TASK_PREFIX}%`),
              sql`strpos(${text}, ${MODEL_KEY}::text) > 0`,
            ),
          )
          .orderBy(asc(traceEvents.runId), asc(traceEvents.sequence)),
      )

      const calls = new Map<string, RecordedModelCall>()
      for (const { runId, sequence, name, at, role, head, tail } of rows) {
        const read = tailOf(tail)
        const callId = /^\{"callId":"([^"\\]+)"/.exec(head)?.[1]
        const [attempt, charge] = [ModelAttempt.safeParse(read?.model).data, ModelCharge.safeParse(read?.model).data]
        if (name === CallStarted) {
          const whole = callId && attempt ? null : TRACE_EVENT_DATA[CallStarted].safeParse(await wholeOf(runId, sequence)).data
          const asked = attempt ?? whole?.model
          const key = `${runId} ${callId ?? whole?.callId}`
          // The call of a tool can hold the same words. Of an event that was recorded twice, the first one counts.
          if (!asked || calls.has(key)) continue
          calls.set(key, { startedAt: at, role: Role.safeParse(role).data ?? null, asked, end: null })
        } else {
          const whole = callId && charge ? null : TRACE_EVENT_DATA[CallEnded].safeParse(await wholeOf(runId, sequence)).data
          const call = calls.get(`${runId} ${callId ?? whole?.callId}`)
          const model = charge ?? whole?.model
          if (call && model) call.end ??= { charge: model, hasFailed: whole ? whole.failure !== null : read!.hasFailed }
        }
      }
      return [...calls.values()]
    },
  }
}
