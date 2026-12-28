import { describe, expect, test } from "bun:test"
import { estimateCost, runsLocally } from "../../../src/modules/models"

const usage = (inputTokens: number, cachedInputTokens: number | null, outputTokens: number) => ({ inputTokens, cachedInputTokens, outputTokens, reasoningTokens: null, totalTokens: inputTokens + outputTokens })

describe("what a call is estimated to cost", () => {
  test.each([
    ["everything at its own price", { input: 2, cachedInput: 0.5, output: 8 }, usage(1_000, 400, 100), 0.0022],
    ["no other price for the cache", { input: 2, cachedInput: null, output: 8 }, usage(1_000, 400, 100), 0.0028],
    ["then unknown cached tokens do not matter", { input: 2, cachedInput: null, output: 8 }, usage(1_000, null, 100), 0.0028],
    ["nor if both prices are equal", { input: 2, cachedInput: 2, output: 8 }, usage(1_000, null, 100), 0.0028],
    ["a cached price of 0", { input: 1, cachedInput: 0, output: 1 }, usage(1_000_000, 1_000_000, 0), 0],
    ["a price of 0 is known", { input: 0, cachedInput: null, output: 0 }, usage(5, 0, 5), 0],
    ["without the noise of binary fractions", { input: 0.1, cachedInput: null, output: 0.2 }, usage(1, 0, 1), 0.0000003],
  ])("%s", (_, price, tokens, cost) => {
    expect(estimateCost(price, tokens)).toBe(cost)
  })

  test("it is unknown, and not 0, if a part of it is unknown", () => {
    const price = { input: 2, cachedInput: 0.5, output: 8 }
    expect(estimateCost(null, usage(1, 0, 1))).toBeUndefined()
    expect(estimateCost(price, null)).toBeUndefined()
    expect(estimateCost(price, usage(1_000, null, 100))).toBeUndefined()
  })
})

test("only a model of this machine is local", () => {
  expect(["transformers.js/Xenova/e5", "deepseek/transformers.js/x", "transformers/x"].map(runsLocally)).toEqual([true, false, false])
})
