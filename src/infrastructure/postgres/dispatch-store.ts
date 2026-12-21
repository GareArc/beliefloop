import { and, asc, count, eq, lte, sql } from "drizzle-orm"
import { OperationError, OperationErrorCode } from "../../../contracts"
import type { TraceStore } from "../../modules/trace"
import { historyOf } from "../../runtime/budget"
import { DispatchState, type DispatchStore, TakeStatus, type TaskOwner } from "../../runtime/dispatch-store"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { dispatchCursor, dispatches } from "./schema/dispatch"
import { createPostgresTraceStore } from "./trace-store"

const isPending = eq(dispatches.state, DispatchState.Pending)
// The first key of the advisory lock that every attempt at a task takes to spend a model call or to decide.
const TASK_LOCKS = 7_203_115

export function createDispatchStore(database: Pick<Database, "db" | "transaction">): DispatchStore {
  const { db, transaction } = database
  const traces = createPostgresTraceStore(database)

  // Attempts at one task take turns here, so of two that see the last call left only the first spends it. The advisory
  // lock also covers a task without a row. The row lock lets nobody else claim the task before the work is stored.
  const whileOwning = <T>(owner: TaskOwner, work: (inside: TraceStore) => Promise<T>) =>
    transaction(async queries => {
      await queries.execute(sql`select pg_advisory_xact_lock(${TASK_LOCKS}, hashtext(${owner.taskId}))`)
      const [row] = await queries
        .select({ claim: dispatches.claim })
        .from(dispatches)
        .where(eq(dispatches.taskId, owner.taskId))
        .for("update")
      const owns = row ? owner.claim !== null && row.claim === owner.claim : owner.claim === null
      if (!owns) throw new OperationError(OperationErrorCode.Cancelled, "Another attempt has taken over this task")
      return work(createPostgresTraceStore({ db: queries }))
    })

  return {
    async cursor() {
      const [row] = await translated(() => db.select().from(dispatchCursor))
      if (!row) throw new DatabaseError(OperationErrorCode.Misconfigured, "The dispatch cursor is missing")
      return row.watermark
    },

    // The conditional update also locks the cursor, so of several processes with one batch only the first stores it.
    advance: ({ from, to, tasks, now }) =>
      transaction(async queries => {
        const moved = await queries
          .update(dispatchCursor)
          .set({ watermark: to })
          .where(eq(dispatchCursor.watermark, from))
          .returning()
        if (moved.length === 0) return false
        const rows = tasks.map(({ taskId, unit, causes }) => ({
          taskId,
          seeds: unit.seeds,
          minWatermark: unit.minWatermark,
          causes,
          state: DispatchState.Pending,
          attempts: 0,
          claimableAt: now.toISOString(),
        }))
        if (rows.length > 0) await queries.insert(dispatches).values(rows)
        return true
      }),

    claim: ({ now, leaseEnd }) =>
      transaction(async queries => {
        const [next] = await queries
          .select({ taskId: dispatches.taskId })
          .from(dispatches)
          .where(and(isPending, lte(dispatches.claimableAt, now.toISOString())))
          .orderBy(asc(dispatches.claimableAt), asc(dispatches.taskId))
          .limit(1)
          .for("update", { skipLocked: true })
        if (!next) return null
        const claim = crypto.randomUUID()
        const [row] = await queries
          .update(dispatches)
          .set({ claim, attempts: sql`${dispatches.attempts} + 1`, claimableAt: leaseEnd.toISOString() })
          .where(eq(dispatches.taskId, next.taskId))
          .returning()
        const { taskId, seeds, minWatermark, causes, attempts, failure } = row!
        return { taskId, unit: { seeds, minWatermark }, causes, attempts, failure, claim }
      }),

    async settle({ taskId, claim }, settlement) {
      const owned = and(eq(dispatches.taskId, taskId), eq(dispatches.claim, claim), isPending)
      const { state } = settlement
      const failure = "failure" in settlement ? settlement.failure : null
      const retry = state === DispatchState.Pending && {
        claimableAt: settlement.claimableAt.toISOString(),
        ...(!settlement.countsAttempt && { attempts: sql`${dispatches.attempts} - 1` }),
      }
      const settled = await translated(() =>
        db
          .update(dispatches)
          .set({ state, failure, claim: null, ...retry })
          .where(owned)
          .returning({ taskId: dispatches.taskId }),
      )
      return settled.length > 0
    },

    async countPending() {
      const [row] = await translated(() => db.select({ pending: count() }).from(dispatches).where(isPending))
      return row!.pending
    },

    take: (taskId, { now, leaseEnd }) =>
      transaction(async queries => {
        const [row] = await queries.select().from(dispatches).where(eq(dispatches.taskId, taskId)).for("update")
        if (!row) return { status: TakeStatus.Unmanaged }
        if (row.claim && Date.parse(row.claimableAt) > now.getTime()) return { status: TakeStatus.Busy }
        const claim = crypto.randomUUID()
        await queries
          .update(dispatches)
          .set({ claim, claimableAt: leaseEnd.toISOString() })
          .where(eq(dispatches.taskId, taskId))
        const { seeds, minWatermark, causes, attempts, failure } = row
        const task = { taskId, unit: { seeds, minWatermark }, causes, attempts, failure, claim }
        return { status: TakeStatus.Taken, task, claimableAt: new Date(row.claimableAt) }
      }),

    async giveBack({ taskId, claim }, { completed, claimableAt }) {
      const finished = completed && { state: DispatchState.Completed, failure: null }
      const given = await translated(() =>
        db
          .update(dispatches)
          .set({ claim: null, claimableAt: claimableAt.toISOString(), ...finished })
          .where(and(eq(dispatches.taskId, taskId), eq(dispatches.claim, claim)))
          .returning({ taskId: dispatches.taskId }),
      )
      return given.length > 0
    },

    tracesOf(owner, admission) {
      return {
        ...traces,
        append(run, event) {
          if (!admission.isNeededFor(event)) return traces.append(run, event)
          return whileOwning(owner, async inside => {
            admission.check(await historyOf(inside, owner.taskId))
            return inside.append(run, event)
          })
        },
        // A failed insert would end the transaction, so an existing decision is looked up first. The lock keeps it valid.
        appendJudgment: (run, event) =>
          whileOwning(owner, async inside => ((await inside.findJudgment(run.taskId)) ? null : inside.appendJudgment(run, event))),
      }
    },
  }
}
