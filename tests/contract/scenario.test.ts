import { expect, test } from "bun:test"
import { loadExpectations } from "../../evals/expectations"
import { loadInputs } from "../../evals/scenario"

const SCENARIO = "publishing-defaults"
const { captures, reply } = await loadInputs(SCENARIO)
const expectations = await loadExpectations(SCENARIO)

test("every expectation refers to captures that exist", () => {
  const ids = new Set(captures.map(({ source }) => source.id))
  expect(ids.size).toBe(captures.length)
  for (const { known, incoming, must_cite } of expectations) {
    const available = [...known, incoming]
    expect(available.filter(id => !ids.has(id))).toEqual([])
    expect(known).not.toContain(incoming)
    expect(must_cite.filter(id => !available.includes(id))).toEqual([])
  }
})

test("the held-out pair differs only in whether the reply was admitted", () => {
  const input = (id: string) => {
    const { known, incoming } = expectations.find(expectation => expectation.id === id)!
    return { known, incoming }
  }
  expect(input("held-out-after")).toEqual(input("held-out-before"))
})

test("no evaluator vocabulary reaches the inputs", () => {
  const visible = captures.map(({ source, bytes }) => JSON.stringify(source) + new TextDecoder().decode(bytes))
  const forbidden = [...expectations.map(({ id }) => id), "expect", "held-out", "violation", "ask", "unrelated"]
  for (const text of [...visible, reply]) {
    for (const word of forbidden) expect(text.toLowerCase()).not.toMatch(new RegExp(`\\b${word}\\b`))
  }
})
