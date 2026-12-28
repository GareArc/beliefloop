import { and, eq } from "drizzle-orm"
import type { Candidate } from "@beliefloop/contracts"
import { CandidateState, type CandidateStore } from "../../runtime/candidates"
import type { Database } from "./database"
import { translated } from "./errors"
import { candidates } from "../../../db/core/schema/scheduling"

export const isCandidate = ({ operationId, output: { resultIndex, outputIndex } }: Candidate) =>
  and(eq(candidates.operationId, operationId), eq(candidates.resultIndex, resultIndex), eq(candidates.outputIndex, outputIndex))

export function createCandidateStore({ db }: Pick<Database, "db">): CandidateStore {
  return {
    async stage(staged) {
      const rows = staged.map(({ candidate: { operationId, output }, quietUntil, ...candidate }) => ({
        ...candidate,
        ...output,
        operationId,
        state: CandidateState.Waiting,
        round: 0,
        quietUntil: quietUntil.toISOString(),
      }))
      if (rows.length > 0) await translated(() => db.insert(candidates).values(rows).onConflictDoNothing())
    },

    async find(candidate) {
      const [row] = await translated(() => db.select().from(candidates).where(isCandidate(candidate)))
      if (!row) return null
      const { dependencies, state, round, quietUntil, ticketId, reason } = row
      return { candidate, dependencies, state, round, quietUntil: new Date(quietUntil), ticketId, reason }
    },

    async conclude({ candidate, round }, outcome) {
      const { state } = outcome
      const ends = "quietUntil" in outcome ? { quietUntil: outcome.quietUntil.toISOString() } : {}
      const concluded = await translated(() =>
        db
          .update(candidates)
          .set({
            state,
            ticketId: "ticketId" in outcome ? outcome.ticketId : null,
            reason: "reason" in outcome ? outcome.reason : null,
            ...ends,
          })
          .where(and(isCandidate(candidate), eq(candidates.state, CandidateState.Reviewing), eq(candidates.round, round)))
          .returning({ round: candidates.round }),
      )
      return concluded.length > 0
    },
  }
}
