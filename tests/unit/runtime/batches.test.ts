import { describe, expect, test } from "bun:test"
import { ActorKind, beliefKey, type CommitFeedEntry } from "../../../contracts"
import { explorationTasks, type InvestigatingRole, partition, periodOf, readFeed, SeedOrigin, selectBatch, type WaitingSeed } from "../../../src/runtime/batches"
import { as, belief } from "../../contract/examples"

const START = Date.UTC(2026, 0, 1)
const at = (ms: number) => new Date(START + ms)
const { Investigator, Skeptic } = ActorKind

type Change = { id: string; revision?: number; state?: "active" | "retired" }
const entry = (watermark: number, kind: ActorKind, ...changes: Change[]): CommitFeedEntry => ({
  commit: {
    operation_id: `op-${watermark}`,
    watermark,
    ...as(kind),
    causes: [],
    changes: changes.map(({ id, revision = 1 }) => ({
      before: revision === 1 ? null : { belief_id: id, revision: revision - 1 },
      after: { belief_id: id, revision },
    })),
  },
  revisions: changes.map(({ id, revision = 1, state = "active" }) => belief({ id, revision, state, recorded_at: at(-watermark).toISOString() })),
})

describe("the feed", () => {
  test("gives a Seed for each new Active Belief, whoever created it", () => {
    const { seeds, outdated } = readFeed([
      entry(1, ActorKind.Provider, { id: "B-1" }, { id: "B-2" }),
      entry(2, Investigator, { id: "B-3" }),
      entry(3, ActorKind.Dream, { id: "B-4" }),
    ])
    expect(seeds.map(({ ref, origin, cause, position }) => [beliefKey(ref), origin, cause, position])).toEqual([
      ["B-1@1", SeedOrigin.Evidence, "op-1", 0],
      ["B-2@1", SeedOrigin.Evidence, "op-1", 1],
      ["B-3@1", SeedOrigin.Inference, "op-2", 0],
      ["B-4@1", SeedOrigin.Inference, "op-3", 0],
    ])
    expect(outdated).toEqual([])
  })

  test("a retirement is no Seed, and takes back a Seed that has not left the page", () => {
    const { seeds, outdated } = readFeed([
      entry(1, ActorKind.Provider, { id: "B-1" }, { id: "B-2" }),
      entry(2, ActorKind.Dream, { id: "B-3" }, { id: "B-1", revision: 2, state: "retired" }),
    ])
    expect(seeds.map(({ ref }) => beliefKey(ref))).toEqual(["B-2@1", "B-3@1"])
    expect(outdated).toEqual([{ belief_id: "B-1", revision: 1 }])
  })
})

// The nth Seed is n ms old at START.
const seedsOf = (origin: SeedOrigin, count: number, role: InvestigatingRole = Investigator): WaitingSeed[] =>
  Array.from({ length: count }, (_, index) => ({
    ref: { belief_id: `${origin}-${index}`, revision: 1 },
    origin,
    cause: `op-${origin}-${index}`,
    watermark: index + 1,
    position: 0,
    recordedAt: at(-index - 1).toISOString(),
    role,
  }))

describe("a batch", () => {
  const policy = { seeds: 4, maxAgeMs: 1_000, unitSize: 3 }
  const allowance = { periodMs: 1_000, seeds: 10, internalSeeds: 4 }
  const NONE = { all: 0, internal: 0 }
  const select = (evidence: number, inferences: number, { now = 0, started = NONE, flushNow = false } = {}) => {
    const waiting = [...seedsOf(SeedOrigin.Evidence, evidence), ...seedsOf(SeedOrigin.Inference, inferences)]
    const { batch, held } = selectBatch({ waiting, started, allowance, policy, now: at(now), flushNow })
    const count = (origin: SeedOrigin) => batch.filter(seed => seed.origin === origin).length
    return [count(SeedOrigin.Evidence), count(SeedOrigin.Inference), held]
  }

  test.each<[string, Parameters<typeof select>, ReturnType<typeof select>]>([
    ["nothing waits", [0, 0], [0, 0, false]],
    ["too few young Seeds wait", [2, 1], [0, 0, false]],
    ["the count fills a batch, evidence first", [3, 4], [3, 1, false]],
    ["the age starts what waits", [1, 0, { now: 999 }], [1, 0, false]],
    ["one ms earlier it still waits", [1, 0, { now: 998 }], [0, 0, false]],
    ["a drain waits for nothing", [1, 1, { flushNow: true }], [1, 1, false]],
    ["a clock that is behind only delays", [1, 0, { now: -5_000 }], [0, 0, false]],
    ["a used-up allowance holds everything", [4, 4, { started: { all: 10, internal: 0 } }], [0, 0, true]],
    ["what is left of it is used, also for less than a batch", [4, 0, { now: 999, started: { all: 8, internal: 0 } }], [2, 0, true]],
    ["inferences end at their own share, and evidence goes on", [4, 4, { started: { all: 4, internal: 4 } }], [4, 0, true]],
    ["more starts than the present settings allow leave nothing", [1, 1, { flushNow: true, started: { all: 99, internal: 99 } }], [0, 0, true]],
  ])("%s", (_, input, expected) => {
    expect(select(...input)).toEqual(expected)
  })
})

test("a unit has one role, names only its own causes, and has an ID that no other unit has", () => {
  const seeds = seedsOf(SeedOrigin.Evidence, 3)
  const tasks = partition([...seeds, ...seedsOf(SeedOrigin.Evidence, 1, Skeptic)], 9, 2)
  expect(tasks.map(({ taskId, role, unit, causes }) => [taskId, role, unit.seeds.length, unit.minWatermark, causes])).toEqual([
    ["investigate-1-1", Investigator, 2, 9, ["op-evidence-0", "op-evidence-1"]],
    ["investigate-3-1", Investigator, 1, 9, ["op-evidence-2"]],
    ["challenge-1-1", Skeptic, 1, 9, ["op-evidence-0"]],
  ])
  const explored = explorationTasks(seeds.map(({ ref }) => ref), [Investigator, Skeptic], 9, 2, at(0))
  expect(explored.map(({ role, unit, causes }) => [role, unit.seeds.length, causes])).toEqual([
    [Investigator, 2, []],
    [Investigator, 1, []],
    [Skeptic, 2, []],
    [Skeptic, 1, []],
  ])
  expect(new Set([...tasks, ...explored].map(({ taskId }) => taskId)).size).toBe(7)
})

test("a period begins at a multiple of its length, whenever a process starts", () => {
  expect([0, 1, 999, 1_000].map(ms => periodOf(at(ms), 1_000).getTime() - START)).toEqual([0, 0, 0, 1_000])
})
