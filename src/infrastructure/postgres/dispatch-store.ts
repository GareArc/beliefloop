import { and, asc, count, eq, lte, sql } from "drizzle-orm"
import { OperationErrorCode } from "../../../contracts"
import { DispatchState, type DispatchStore } from "../../runtime/dispatch-store"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { dispatchCursor, dispatches } from "./schema/dispatch"

const isPending = eq(dispatches.state, DispatchState.Pending)

export function createDispatchStore({ db, transaction }: Pick<Database, "db" | "transaction">): DispatchStore {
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
  }
}
