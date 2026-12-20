import { expect, test } from "bun:test"
import { ActorKind, type CommitFeedEntry } from "../../../contracts"
import { planMove } from "../../../src/runtime/batches"
import { as, belief } from "../../contract/examples"

const START = Date.UTC(2026, 0, 1)
const policy = { seeds: 4, maxAgeMs: 1_000, unitSize: 3 }

// One commit per count. A negative count stands for a commit of the Investigator. Commit n is n ms old at START.
const feed = (...counts: number[]): CommitFeedEntry[] =>
  counts.map((count, index) => {
    const watermark = index + 1
    const revisions = Array.from({ length: Math.abs(count) }, (_, position) =>
      belief({ id: `B-${watermark}-${position}`, recorded_at: new Date(START - watermark).toISOString() }),
    )
    const changes = revisions.map(({ id }) => ({ before: null, after: { belief_id: id, revision: 1 } }))
    const { actor } = as(count < 0 ? ActorKind.Investigator : ActorKind.Provider)
    return { commit: { operation_id: `op-${watermark}`, watermark, actor, causes: [], changes }, revisions }
  })
const plan = (entries: CommitFeedEntry[], { at = START, flushNow = false } = {}) => {
  const move = planMove({ entries, from: 0, now: new Date(at), policy, flushNow })
  return move && { to: move.to, units: move.tasks.map(({ unit }) => unit.seeds.length) }
}

test.each<[string, number[], object, ReturnType<typeof plan>]>([
  ["an empty feed stays", [], {}, null],
  ["too few young seeds wait", [1, 1], {}, null],
  ["internal commits are passed over", [-1, -2], {}, { to: 2, units: [] }],
  ["nothing passes a commit that waits", [-1, -1, 1, -1], {}, { to: 2, units: [] }],
  ["nothing moves once the oldest waiting commit is next", [1, -1, -1], {}, null],
  ["the count fills a batch", [1, 3], {}, { to: 2, units: [3, 1] }],
  ["a batch ends with the commit that fills it", [3, 4, 1], {}, { to: 2, units: [3, 3, 1] }],
  ["internal commits do not count", [3, -5], {}, null],
  ["the age flushes what waits", [1, -1, 1], { at: START + 999 }, { to: 3, units: [2] }],
  ["one ms earlier it still waits", [1, -1, 1], { at: START + 998 }, null],
  ["a drain waits for nothing", [1, -1], { flushNow: true }, { to: 1, units: [1] }],
  ["a clock that is behind only delays", [1], { at: START - 5_000 }, null],
])("%s", (_, counts, options, expected) => {
  expect(plan(feed(...counts), options)).toEqual(expected)
})

test("the same batch always gives the same tasks, and each unit names only its own causes", () => {
  const input = { entries: feed(2, -1, 2), from: 0, now: new Date(START), policy, flushNow: false }
  const move = planMove(input)!
  expect(planMove(input)).toEqual(move)
  expect(move.tasks.map(({ taskId, unit, causes }) => [taskId, unit.minWatermark, causes])).toEqual([
    ["investigate-3-1", 3, ["op-1", "op-3"]],
    ["investigate-3-2", 3, ["op-3"]],
  ])
})
