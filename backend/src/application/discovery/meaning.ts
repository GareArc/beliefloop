import { type CognitiveRead, type CommitFeed, type Id, OperationError, OperationErrorCode, ProjectionStatus } from "@beliefloop/contracts"
import { CoverageReason } from "@beliefloop/contracts/http"
import { SEMANTIC } from "../../modules/memory"
import { type Clock, within } from "../../shared/clock"

// How many Beliefs the index is asked for. The filters apply afterwards.
const CANDIDATES = 50
// Of those that the filters let through, the nearest ones that become hits. The index always names the nearest, however
// far they are, and its scores mean something else with every embedding model. So a fixed few, after every hit by words.
export const NEAREST = 10
const ANSWER_MS = 5_000

export type MeaningPorts = {
  read: Pick<CognitiveRead, "invoke">
  // Tells whether the index has read everything.
  feed: Pick<CommitFeed, "read">
  clock: Clock
}
// `reason` says why hits can be missing, or null.
export type Meaning = { ids: Id[]; reason: typeof CoverageReason.MeaningUnavailable | typeof CoverageReason.IndexBehind | null }

const UNAVAILABLE: Meaning = { ids: [], reason: CoverageReason.MeaningUnavailable }

// The Beliefs that are nearest in meaning, from the Memory Projection. It is optional: whatever is wrong with it, the
// search by words goes on.
export function createMeaning({ read, feed, clock }: MeaningPorts) {
  return async (text: string, options: { includeRetired: boolean }): Promise<Meaning> => {
    const calledOff = new AbortController()
    const late = new OperationError(OperationErrorCode.Timeout, "The index for meaning did not answer in time")
    try {
      const input = { text, limit: CANDIDATES, include_retired: options.includeRetired }
      const { status, checkpoint, hits } = await within(clock, ANSWER_MS, read.invoke(SEMANTIC, input, { outsideRun: true, signal: calledOff.signal }), late)
      if (status !== ProjectionStatus.Ready) return UNAVAILABLE
      const later = await feed.read({ after: checkpoint, limit: 1 })
      return { ids: [...new Set(hits.map(({ belief_id }) => belief_id))], reason: later.length > 0 ? CoverageReason.IndexBehind : null }
    } catch (error) {
      if (!(error instanceof OperationError)) throw error
      return UNAVAILABLE
    } finally {
      calledOff.abort()
    }
  }
}
