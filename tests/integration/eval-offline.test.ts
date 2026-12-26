// The offline evaluation over the real Memory with a simulated encoder.
import { expect, test } from "bun:test"
import { evaluate } from "../../scripts/eval-offline"

test("the cases replay to the same summary on the real Memory, although each case has a database of its own", async () => {
  const run = () => evaluate({ only: ["mixed", "contradiction", "code-changed-again"], retrieval: "memory" })
  const [first, second] = [await run(), await run()]
  expect(JSON.stringify(second)).toBe(JSON.stringify(first))
  expect(first.cases.map(({ suite, failures }) => [suite, failures])).toEqual([["dream", []], ["investigator", []], ["skeptic", []]])
  expect(first.cases.every(({ roles }) => roles.some(({ retrieval }) => retrieval!.records.length > 0))).toBe(true)
}, 60_000)
