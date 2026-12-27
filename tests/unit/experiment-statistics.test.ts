import { describe as group, expect, test } from "bun:test"
import { describe, intervalOf } from "../../scripts/experiment-statistics"

group("Statistics of the experiments", () => {
  test("A sample keeps its extremes, and P95 is one of its values", () => {
    const numbers = Array.from({ length: 40 }, (_, index) => index + 1)
    expect(describe(numbers)).toMatchObject({ n: 40, mean: 20.5, median: 20.5, min: 1, max: 40, p95: 38 })
    expect(describe([7])).toMatchObject({ mean: 7, sd: null, p95: 7 })
    expect(describe([])).toBeNull()
  })

  test("A constant ratio has no spread, and the same pairs give the same interval", () => {
    const pairs = [100, 250, 900].map((other, index) => ({ scenario: `case ${index}`, own: other / 2, other }))
    expect(intervalOf(pairs)).toEqual({ ratio: 0.5, low: 0.5, high: 0.5 })
    expect(intervalOf(pairs)).toEqual(intervalOf(pairs))
  })

  // A generator that repeats early draws the same few samples and gets such an interval wrong.
  test("The interval of a mean of known noise is as wide as the theory says", () => {
    const pairs = Array.from({ length: 100 }, (_, index) => ({ scenario: `case ${index}`, own: index % 2 ? 1.5 : 0.5, other: 1 }))
    const { ratio, low, high } = intervalOf(pairs)
    expect(ratio).toBe(1)
    // A standard error of 0.05, so 1.96 of them on each side.
    expect(low).toBeWithin(0.89, 0.915)
    expect(high).toBeWithin(1.085, 1.11)
  })

  test("Repeats of one case are no independent observations", () => {
    const once = [{ scenario: "a", own: 1, other: 2 }, { scenario: "b", own: 2, other: 2 }]
    const often = once.flatMap(pair => Array.from({ length: 50 }, () => pair))
    expect(intervalOf(often)).toEqual(intervalOf(once))
  })
})
