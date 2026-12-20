import { expect, test } from "bun:test"
import { Counterfactual, loadExpectations } from "../../evals/expectations"
import { loadInputs } from "../../evals/scenario"

const SCENARIO = "publishing-defaults"
const { captures, replies } = await loadInputs(SCENARIO)
const { counterfactual, cases } = await loadExpectations(SCENARIO)

test("every expectation refers to captures and replies that exist", () => {
  const ids = new Set(captures.map(({ source }) => source.id))
  expect(ids.size).toBe(captures.length)
  for (const { known, incoming } of [counterfactual, ...cases]) {
    expect([...known, incoming].filter(id => !ids.has(id))).toEqual([])
    expect(known).not.toContain(incoming)
  }
  for (const { known, incoming, must_cite } of cases) {
    expect(must_cite.filter(id => ![...known, incoming].includes(id))).toEqual([])
  }
  for (const { reply } of [...Object.values(counterfactual.worlds), ...cases]) {
    if (reply !== null) expect(Object.keys(replies)).toContain(reply)
  }
})

test("the group needs a control without a reply and two different replies", () => {
  const { control, a, b } = counterfactual.worlds
  for (const worlds of [{ control: a, a, b }, { control, a, b: a }, { control, a, b: control }]) {
    expect(Counterfactual.safeParse({ ...counterfactual, worlds }).error?.message).toContain("two different replies")
  }
})

test("the two replies differ in one word", () => {
  const { a, b } = counterfactual.worlds
  const [first, second] = [a, b].map(({ reply }) => replies[reply!]!.split(" "))
  expect(first!.length).toBe(second!.length)
  expect(first!.filter((word, index) => word !== second![index])).toEqual(["restricted"])
})

test("no evaluator vocabulary reaches the inputs", () => {
  const visible = captures.map(({ source, bytes }) => JSON.stringify(source) + new TextDecoder().decode(bytes))
  const forbidden = [...cases.map(({ id }) => id), "expect", "held-out", "counterfactual", "control", "world", "violation", "ask", "unrelated"]
  for (const text of [...visible, JSON.stringify(replies)]) {
    for (const word of forbidden) expect(text.toLowerCase()).not.toMatch(new RegExp(`\\b${word}\\b`))
  }
})
