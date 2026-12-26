import { eq } from "drizzle-orm"
import type { Id, Timestamp } from "../../../contracts"
import { type PaidCallGate, paidCallsPaused } from "../../shared/paid-calls"
import type { Database } from "./database"
import { translated } from "./errors"
import { paidCallControl } from "./schema/settings"

export type PaidCallState = { isPaused: boolean; changedAt: Timestamp | null; changedBy: Id | null; reason: string | null }
export type PaidCallControl = PaidCallGate & {
  state(): Promise<PaidCallState>
  // Resolves once no new paid call can start in any process that uses this database, and the pause outlasts a restart. Again,
  // it changes nothing.
  pause(change: { by: Id; at: Timestamp; reason: string | null }): Promise<PaidCallState>
  release(change: { by: Id; at: Timestamp }): Promise<PaidCallState>
}

const THE_ROW = eq(paidCallControl.id, "all")

// Admission and acknowledgment meet at one row. Each request starts while its transaction holds a shared lock on the row,
// and a pause has to change the row, so it waits for the requests that are being started and lets in none after them. If
// the database cannot be asked, no call starts.
export function createPaidCallControl({ db, transaction }: Pick<Database, "db" | "transaction">): PaidCallControl {
  const stateOf = (row: typeof paidCallControl.$inferSelect | undefined): PaidCallState => {
    // The migration wrote it. Without it nobody can tell, and then nothing may be spent.
    if (!row) return { isPaused: true, changedAt: null, changedBy: null, reason: "The record of the pause is missing" }
    const { id: _, ...state } = row
    return state
  }
  async function state(): Promise<PaidCallState> {
    const [row] = await translated(() => db.select().from(paidCallControl).where(THE_ROW))
    return stateOf(row)
  }
  const change = (isPaused: boolean, by: Id, at: Timestamp, reason: string | null) =>
    transaction(async queries => {
      const [row] = await queries.select().from(paidCallControl).where(THE_ROW).for("update")
      if (row && row.isPaused === isPaused) return stateOf(row)
      const next = { isPaused, changedBy: by, changedAt: at, reason }
      await queries.insert(paidCallControl).values({ id: "all", ...next }).onConflictDoUpdate({ target: paidCallControl.id, set: next })
      return next
    })

  return {
    state,
    pause: ({ by, at, reason }) => change(true, by, at, reason),
    release: ({ by, at }) => change(false, by, at, null),

    async check() {
      if ((await state()).isPaused) throw paidCallsPaused()
    },

    async issue<T>(send: () => Promise<T>): Promise<T> {
      let sent: Promise<T> | null = null
      try {
        await transaction(async queries => {
          const [row] = await queries.select().from(paidCallControl).where(THE_ROW).for("share")
          if (stateOf(row).isPaused) throw paidCallsPaused()
          sent = send()
          // It is awaited below. Until then its failure is not unhandled.
          sent.catch(() => {})
        })
      } catch (error) {
        // The request is on its way, and a lost end of the transaction cannot call it back.
        if (sent === null) throw error
      }
      return sent!
    },
  }
}
