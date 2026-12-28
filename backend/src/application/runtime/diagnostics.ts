import type { ProjectionProgress, Timestamp } from "@beliefloop/contracts"
import { type RuntimeDiagnostics, type ScheduleEntry, ScheduleKind, type StatusReason } from "@beliefloop/contracts/http"
import type { RuntimePolicies } from "./settings"

type Started = { all: number; internal: number }
export type SchedulePorts = {
  // What no setting changes: how often this server looks, and how it tries again.
  intervals: { projectionMs: number; investigationMs: number; guidanceMs: number }
  retries: { attempts: number; delayMs: number }
  // The present period of the allowance.
  allowance(now: Date): Promise<{ from: Timestamp; until: Timestamp; started: Started; left: Started }>
  // When Beliefs were last looked at again, or when the first investigation started. Null if none did.
  lastExploration(): Promise<Date | null>
  // The number of the last commit, and how far each index is. An index that is out of reach is `not_ready`.
  lastCommit(): Promise<number>
  progress(): Promise<ProjectionProgress[]>
}

// The samples follow the clock and not the start of the server, so every process expects the same time.
export const nextSampleAt = (now: Date, everyMs: number): Timestamp => new Date((Math.floor(now.getTime() / everyMs) + 1) * everyMs).toISOString()

export type ScheduleFacts = {
  now: Date
  policies: Pick<RuntimePolicies, "syncEveryMs" | "allowance" | "exploration" | "maintenance">
  // What keeps each kind from starting anything, or null.
  held: Record<ScheduleKind, StatusReason | null>
  lastAt: Record<Exclude<ScheduleKind, "exploration">, Timestamp | null>
  nextCollectionAt: Timestamp | null
  // When the investigation goes on, if it waits for a time.
  investigationUntil: Timestamp | null
}

export async function readDiagnostics({ intervals, retries, ...ports }: SchedulePorts, { now, policies, held, lastAt, nextCollectionAt, investigationUntil }: ScheduleFacts): Promise<RuntimeDiagnostics> {
  // The last commit is read first, so an index that follows meanwhile is never told to be behind by more than it was.
  const lastCommit = await ports.lastCommit()
  const [progress, allowance, explored] = await Promise.all([ports.progress(), ports.allowance(now), ports.lastExploration()])
  const { exploration, maintenance, syncEveryMs } = policies
  const seconds = (ms: number) => ms / 1_000
  const entry = (kind: ScheduleKind, everyMs: number, lastAt: Timestamp | null, nextAt: Timestamp | null = null): ScheduleEntry => ({ kind, everySeconds: seconds(everyMs), lastAt, nextAt, heldBy: held[kind] })
  const free = (kind: ScheduleKind, at: Timestamp | null) => (held[kind] === null ? at : null)
  const { from, until, started, left } = allowance
  return {
    observedAt: now.toISOString(),
    index: { lastCommit, projections: progress.map(({ projection, status, checkpoint }) => ({ projection, status, indexedTo: checkpoint, behind: Math.max(0, lastCommit - checkpoint) })) },
    schedule: [
      entry(ScheduleKind.Projection, intervals.projectionMs, lastAt.projection),
      entry(ScheduleKind.Collection, syncEveryMs, lastAt.collection, free("collection", nextCollectionAt)),
      // A used-up allowance holds it up, and it is known until when.
      entry(ScheduleKind.Investigation, intervals.investigationMs, lastAt.investigation, held.investigation === "allowance_used" ? investigationUntil : free("investigation", investigationUntil)),
      entry(ScheduleKind.Exploration, exploration.everyMs, explored?.toISOString() ?? null, free("exploration", explored && new Date(explored.getTime() + exploration.everyMs).toISOString())),
      entry(ScheduleKind.Guidance, intervals.guidanceMs, lastAt.guidance),
      entry(ScheduleKind.Sample, maintenance.everyMs, lastAt.sample, free("sample", nextSampleAt(now, maintenance.everyMs))),
    ],
    allowance: {
      from,
      until,
      beliefs: { limit: policies.allowance.seeds, started: started.all, left: left.all },
      inferred: { limit: policies.allowance.internalSeeds, started: started.internal, left: left.internal },
    },
    retries: { attempts: retries.attempts, firstDelaySeconds: seconds(retries.delayMs) },
  }
}
