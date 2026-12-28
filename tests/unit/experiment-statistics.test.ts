import { describe as group, expect, test } from "bun:test"
import { describe, intervalOf, leaveOneOut, weigh } from "../../scripts/experiment-statistics"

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

  test("A gain of one large case is large by expectation, smaller by case and gone without its family", () => {
    const own = [{ scenario: "large", family: "same", expectations: 8, pass: 8 }, { scenario: "variation", family: "same", expectations: 2, pass: 1 }, { scenario: "other", family: "other", expectations: 2, pass: 2 }]
    const other = own.map(entry => (entry.scenario === "large" ? { ...entry, pass: 4 } : entry))
    expect(weigh(other)).toMatchObject({ pass: 7, expectations: 12, scenarios: 3, families: 2, byScenario: (0.5 + 0.5 + 1) / 3, byFamily: 0.75 })
    expect(weigh(own)).toMatchObject({ byExpectation: 11 / 12, byScenario: 2.5 / 3, byFamily: 0.875 })
    const [without, rest] = leaveOneOut(own, other)
    expect(without).toMatchObject({ family: "same", own: { pass: 2, expectations: 2 }, other: { pass: 2, expectations: 2 } })
    expect(rest).toMatchObject({ family: "other", own: { pass: 9 }, other: { pass: 5 } })
  })
})
