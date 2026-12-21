import { ActorKind, type CommitFeedEntry, type Watermark } from "../../contracts"
import type { CursorMove, InvestigationTask } from "./dispatch-store"

export type BatchPolicy = {
  // A batch is flushed once this many seeds wait, or once the oldest has waited this long.
  seeds: number
  maxAgeMs: number
  unitSize: number
}

// Only new outside evidence starts an investigation. The commits of a cognitive role never do, or the system would keep
// investigating its own conclusions.
const isEligible = ({ commit }: CommitFeedEntry) => commit.actor.kind === ActorKind.Provider

const countSeeds = (entries: CommitFeedEntry[]) => entries.reduce((total, { commit }) => total + commit.changes.length, 0)

export const isFull = (entries: CommitFeedEntry[], { seeds }: BatchPolicy) =>
  countSeeds(entries.filter(isEligible)) >= seeds

export const holdsSeeds = (entries: CommitFeedEntry[]) => entries.some(isEligible)

type Feed = { entries: CommitFeedEntry[]; from: Watermark; now: Date; policy: BatchPolicy; flushNow: boolean }

// What to do with the commits after `from`. Null if nothing can move yet. Commits without seeds are passed over, but
// never one that still waits. A batch holds whole commits, so it can exceed the policy.
export function planMove({ entries, from, now, policy, flushNow }: Feed): CursorMove | null {
  const last = entries.at(-1)
  if (!last) return null
  const eligible = entries.filter(isEligible)
  const [oldest] = eligible
  if (!oldest) return { from, to: last.commit.watermark, tasks: [], now }

  const age = now.getTime() - Date.parse(oldest.revisions[0]!.recorded_at)
  if (!flushNow && age < policy.maxAgeMs && !isFull(entries, policy)) {
    const to = oldest.commit.watermark - 1
    return to > from ? { from, to, tasks: [], now } : null
  }
  const full = eligible.findIndex((_, index) => countSeeds(eligible.slice(0, index + 1)) >= policy.seeds)
  const batch = full === -1 ? eligible : eligible.slice(0, full + 1)
  const to = batch.at(-1)!.commit.watermark
  return { from, to, tasks: partition(batch, to, policy.unitSize), now }
}

// The IDs follow from the batch, so the same flush always creates the same tasks.
function partition(batch: CommitFeedEntry[], watermark: Watermark, unitSize: number): InvestigationTask[] {
  const changes = batch.flatMap(({ commit }) =>
    commit.changes.map(({ after }) => ({ seed: after, cause: commit.operation_id })),
  )
  return Array.from({ length: Math.ceil(changes.length / unitSize) }, (_, position) => {
    const unit = changes.slice(position * unitSize, (position + 1) * unitSize)
    return {
      taskId: `investigate-${watermark}-${position + 1}`,
      unit: { seeds: unit.map(({ seed }) => seed), minWatermark: watermark },
      causes: [...new Set(unit.map(({ cause }) => cause))],
    }
  })
}
