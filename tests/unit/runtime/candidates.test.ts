import { expect, test } from "bun:test"
import type { BeliefRef } from "../../../contracts"
import { independentOf } from "../../../src/runtime/candidates"

const ref = (belief_id: string, revision = 1): BeliefRef => ({ belief_id, revision })
const due = (id: string, ...on: string[]) => ({ id, dependencies: on.map(name => ref(name)) })
const started = (waiting: ReturnType<typeof due>[], busy: BeliefRef[] = []) => independentOf(waiting, busy).map(({ id }) => id)

test("of candidates that share a dependency only the earliest starts, and unrelated ones start beside it", () => {
  expect(started([due("first", "limit", "change"), due("second", "limit"), due("other", "wiki")])).toEqual(["first", "other"])
})

test("nothing starts that shares a dependency with a review that runs", () => {
  expect(started([due("first", "limit"), due("other", "wiki")], [ref("change"), ref("limit")])).toEqual(["other"])
  // Another revision is another Belief.
  expect(started([due("first", "limit")], [ref("limit", 2)])).toEqual(["first"])
})

test("one that waits is not overtaken by a later one that shares only its other dependency", () => {
  expect(started([due("second", "limit", "change"), due("third", "change")], [ref("limit")])).toEqual([])
})

test("starting them in this order ends, whatever they share", () => {
  let waiting = [due("a", "1", "2"), due("b", "2", "3"), due("c", "3", "4"), due("d", "4", "1"), due("e", "5")]
  const order: string[] = []
  while (waiting.length > 0) {
    const now = started(waiting)
    expect(now.length).toBeGreaterThan(0)
    order.push(...now)
    waiting = waiting.filter(({ id }) => !now.includes(id))
  }
  expect(order).toEqual(["a", "e", "b", "c", "d"])
})
