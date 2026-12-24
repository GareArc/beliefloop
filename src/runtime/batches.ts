import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  BeliefState,
  type CommitFeedEntry,
  type Id,
  type Timestamp,
  type ValueOf,
  type Watermark,
} from "../../contracts"
import type { DispatchTask } from "./dispatch-store"

export type BatchPolicy = {
  // A batch is started once this many Seeds wait, or once the oldest has waited this long.
  seeds: number
  maxAgeMs: number
  unitSize: number
}

// How many Seeds may start in one period of the clock. One Seed counts once for each role that investigates it, however
// it is batched, and a retry counts nothing. Nothing but the next period gives any back.
export type SeedAllowance = {
  periodMs: number
  seeds: number
  // At most this many of them for what the system concluded itself and for exploration. The rest is always left for new
  // evidence, so a stream of inferences cannot starve it.
  internalSeeds: number
}

export type ExplorationPolicy = { everyMs: number; seeds: number }

export const SeedOrigin = { Evidence: "evidence", Inference: "inference", Exploration: "exploration" } as const
export type SeedOrigin = ValueOf<typeof SeedOrigin>

// A Belief that became Active, at its place in the feed. `cause` is the operation that created it.
export type NewSeed = {
  ref: BeliefRef
  origin: SeedOrigin
  cause: Id
  watermark: Watermark
  position: number
  recordedAt: Timestamp
}
// The roles that investigate. Each of them takes every Seed once.
export type InvestigatingRole = typeof ActorKind.Investigator | typeof ActorKind.Skeptic
export type WaitingSeed = NewSeed & { role: InvestigatingRole }

// What a page of the feed means for the schedule. Every new Active Belief is a Seed, whoever created it. `outdated` are
// the revisions that are no longer the head of their Belief: they are no Seeds any more, and no candidate can rest on them.
export function readFeed(entries: CommitFeedEntry[]): { seeds: NewSeed[]; outdated: BeliefRef[] } {
  const outdated = entries.flatMap(({ commit }) => commit.changes.flatMap(({ before }) => (before ? [before] : [])))
  const gone = new Set(outdated.map(beliefKey))
  const seeds = entries.flatMap(({ commit, revisions }) =>
    revisions.flatMap(({ id, revision, state, recorded_at }, position): NewSeed[] => {
      const ref = { belief_id: id, revision }
      if (state !== BeliefState.Active || gone.has(beliefKey(ref))) return []
      const origin = commit.actor.kind === ActorKind.Provider ? SeedOrigin.Evidence : SeedOrigin.Inference
      return [{ ref, origin, cause: commit.operation_id, watermark: commit.watermark, position, recordedAt: recorded_at }]
    }),
  )
  return { seeds, outdated }
}

export const periodOf = (now: Date, periodMs: number): Date => new Date(Math.floor(now.getTime() / periodMs) * periodMs)

export type Started = { all: number; internal: number }

export const seedsLeft = ({ seeds, internalSeeds }: SeedAllowance, started: Started) => {
  const all = Math.max(0, seeds - started.all)
  return { all, internal: Math.min(all, Math.max(0, internalSeeds - started.internal)) }
}

type Waiting = { waiting: WaitingSeed[]; started: Started; allowance: SeedAllowance; policy: BatchPolicy; now: Date; flushNow: boolean }

// The Seeds to start now, new evidence first and otherwise in the order given. None while too few wait and all are young.
// `held` says that the allowance keeps some of `waiting` back.
export function selectBatch({ waiting, started, allowance, policy, now, flushNow }: Waiting): { batch: WaitingSeed[]; held: boolean } {
  const left = seedsLeft(allowance, started)
  const [fresh, own] = [true, false].map(isEvidence =>
    waiting.filter(({ origin }) => (origin === SeedOrigin.Evidence) === isEvidence),
  ) as [WaitingSeed[], WaitingSeed[]]
  const evidence = fresh.slice(0, left.all)
  const internal = own.slice(0, Math.min(left.internal, left.all - evidence.length))
  const allowed = [...evidence, ...internal]
  const held = allowed.length < waiting.length
  const batch = allowed.slice(0, policy.seeds)
  const isOld = batch.some(({ recordedAt }) => now.getTime() - Date.parse(recordedAt) >= policy.maxAgeMs)
  return { batch: flushNow || isOld || batch.length >= policy.seeds ? batch : [], held }
}

// One role per unit. A Seed starts once per role, so the place of the first Seed in the feed makes an ID that no other
// unit has.
export function partition(batch: WaitingSeed[], minWatermark: Watermark, unitSize: number): DispatchTask[] {
  return [...Map.groupBy(batch, ({ role }) => role)].flatMap(([role, seeds]) =>
    unitsOf(seeds, unitSize).map(unit => ({
      taskId: `${role === ActorKind.Investigator ? "investigate" : "challenge"}-${unit[0]!.watermark}-${unit[0]!.position + 1}`,
      role,
      unit: { seeds: unit.map(({ ref }) => ref), minWatermark },
      causes: [...new Set(unit.map(({ cause }) => cause))],
      review: null,
    })),
  )
}

// Exploration has no cause: nothing happened that asked for it.
export function explorationTasks(refs: BeliefRef[], roles: InvestigatingRole[], minWatermark: Watermark, unitSize: number, now: Date): DispatchTask[] {
  return roles.flatMap(role =>
    unitsOf(refs, unitSize).map((seeds, index) => ({
      taskId: `explore-${now.getTime()}-${role}-${index + 1}`,
      role,
      unit: { seeds, minWatermark },
      causes: [],
      review: null,
    })),
  )
}

const unitsOf = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))
