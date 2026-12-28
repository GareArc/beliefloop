import { and, asc, desc, eq, inArray, isNotNull, min, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { type ActorRef, type Id, OperationError, OperationErrorCode, type TraceEvent, TraceEventName, type TraceRef } from "@beliefloop/contracts"
import type { NewTraceEvent, TraceCatalog, TraceRun, TraceStore } from "../../modules/trace"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { ONE_DECISION_PER_OPERATION, traceEvents, traceRuns } from "../../../db/core/schema/trace"

const EVENT = {
  runId: traceEvents.runId,
  sequence: traceEvents.sequence,
  timestamp: traceEvents.timestamp,
  name: traceEvents.name,
  links: traceEvents.links,
  data: traceEvents.data,
}

// The start of a run, which names its actor.
const starts = alias(traceEvents, "starts")
const ACTOR = sql`${starts.data} -> 'invocation' -> 'actor'`

export function createPostgresTraceStore({ db }: Pick<Database, "db">): TraceStore & TraceCatalog {
  // One statement takes the next sequence and stores the event, so a rejected event takes none.
  async function insert({ runId, taskId }: TraceRun, event: NewTraceEvent, decides: Id | null): Promise<TraceRef> {
    const { timestamp, name, links, data } = event
    const [stored] = await translated(() =>
      db.execute<{ sequence: number }>(sql`
        with slot as (
          insert into ${traceRuns} (run_id, task_id, next_sequence)
          values (${sql.param(runId, traceRuns.runId)}, ${sql.param(taskId, traceRuns.taskId)}, 1)
          on conflict (run_id) do update set next_sequence = ${traceRuns.nextSequence} + 1
          where ${traceRuns.taskId} = excluded.task_id
          returning run_id, next_sequence - 1 as sequence
        )
        insert into ${traceEvents} (run_id, sequence, timestamp, name, links, data, decides_operation)
        select
          slot.run_id,
          slot.sequence,
          ${sql.param(timestamp, traceEvents.timestamp)}::timestamptz,
          ${sql.param(name, traceEvents.name)}::text,
          ${sql.param(links, traceEvents.links)},
          ${sql.param(data, traceEvents.data)},
          ${sql.param(decides, traceEvents.decidesOperation)}::text
        from slot
        returning sequence
      `),
    )
    if (!stored) throw new OperationError(OperationErrorCode.InvalidInput, "This run belongs to another task")
    return { runId, sequence: stored.sequence }
  }

  return {
    append: (run, event) => insert(run, event, null),

    async appendJudgment(run, event) {
      try {
        return await insert(run, event, run.taskId)
      } catch (error) {
        if (error instanceof DatabaseError && error.constraint === ONE_DECISION_PER_OPERATION) return null
        throw error
      }
    },

    async findRun(runId) {
      const rows = await translated(() =>
        db
          .select({ taskId: traceRuns.taskId, recorded: traceRuns.nextSequence, event: EVENT })
          .from(traceRuns)
          .leftJoin(traceEvents, eq(traceEvents.runId, traceRuns.runId))
          .where(eq(traceRuns.runId, runId))
          .orderBy(asc(traceEvents.sequence)),
      )
      const [run] = rows
      const events = rows.flatMap(({ event }) => event ?? [])
      return run ? { runId, taskId: run.taskId, recorded: run.recorded, events } : null
    },

    async runsOf(operationId) {
      const rows = await translated(() =>
        db
          .select({ runId: traceRuns.runId })
          .from(traceRuns)
          .leftJoin(traceEvents, eq(traceEvents.runId, traceRuns.runId))
          .where(eq(traceRuns.taskId, operationId))
          .groupBy(traceRuns.runId)
          .orderBy(min(traceEvents.timestamp), asc(traceRuns.runId)),
      )
      return rows.map(({ runId }) => runId)
    },

    async findJudgment(operationId): Promise<TraceEvent | null> {
      const [event] = await translated(() =>
        db.select(EVENT).from(traceEvents).where(eq(traceEvents.decidesOperation, operationId)),
      )
      return event ?? null
    },

    // The payload is stored as `JSON.stringify` wrote it, so an ID can be found in its text. It reads every judgment, which
    // is enough for the POC.
    async findJudgmentsNaming(beliefIds): Promise<TraceEvent[]> {
      if (beliefIds.length === 0) return []
      const names = beliefIds.map(id => sql`strpos(${traceEvents.data}::text, ${`"belief_id":${JSON.stringify(id)}`}::text) > 0`)
      return translated(() =>
        db
          .select(EVENT)
          .from(traceEvents)
          .where(and(isNotNull(traceEvents.decidesOperation), or(...names)))
          .orderBy(asc(traceEvents.timestamp), asc(traceEvents.runId), asc(traceEvents.sequence)),
      )
    },

    async judgments() {
      const rows = await translated(() =>
        db
          .select({ operationId: sql<Id>`${traceEvents.decidesOperation}`, runId: traceEvents.runId, sequence: traceEvents.sequence, recordedAt: traceEvents.timestamp, actor: sql<ActorRef>`${ACTOR}` })
          .from(traceEvents)
          .innerJoin(starts, and(eq(starts.runId, traceEvents.runId), eq(starts.name, TraceEventName.RunStarted)))
          .where(isNotNull(traceEvents.decidesOperation))
          .orderBy(desc(traceEvents.timestamp), sql`${traceEvents.decidesOperation} collate "C" desc`),
      )
      return rows.map(({ runId, sequence, ...judgment }) => ({ ...judgment, trace: { runId, sequence } }))
    },

    runsBy: kind =>
      translated(() =>
        db
          .select({ runId: traceRuns.runId, taskId: traceRuns.taskId })
          .from(starts)
          .innerJoin(traceRuns, eq(traceRuns.runId, starts.runId))
          .where(and(eq(starts.name, TraceEventName.RunStarted), sql`${ACTOR} ->> 'kind' = ${kind}`))
          .orderBy(desc(starts.timestamp), desc(starts.runId)),
      ),

    async eventsAt(refs) {
      if (refs.length === 0) return []
      const isNamed = refs.map(({ runId, sequence }) => and(eq(traceEvents.runId, runId), eq(traceEvents.sequence, sequence)))
      return translated(() => db.select(EVENT).from(traceEvents).where(or(...isNamed)))
    },

    async eventsOf(runIds) {
      if (runIds.length === 0) return []
      return translated(() =>
        db.select(EVENT).from(traceEvents).where(inArray(traceEvents.runId, runIds)).orderBy(asc(traceEvents.runId), asc(traceEvents.sequence)),
      )
    },
  }
}
