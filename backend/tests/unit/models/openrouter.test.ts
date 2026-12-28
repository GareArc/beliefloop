import { describe, expect, test } from "bun:test"
import { openRouter, perMillion } from "../../../src/infrastructure/models/providers/openrouter"
import { OPENROUTER_MODELS } from "../../openrouter-models"

const read = (...data: unknown[]) => openRouter.models!.read({ data })!
const withPricing = (pricing: unknown) => read({ ...OPENROUTER_MODELS[0], pricing })[0]!

describe("a price", () => {
  test.each([
    ["0.0000001", 0.1],
    ["0.00000005", 0.05],
    ["0.000000028", 0.028],
    ["0.00003", 30],
    ["0.000001100", 1.1],
    ["1e-7", 0.1],
    ["2.5E-6", 2.5],
    [" 0.000003 ", 3],
    ["0", 0],
    ["0.0", 0],
  ])("of %p US dollars for a token is %p for a million, without the noise of binary fractions", (perToken, price) => {
    expect(perMillion(perToken)).toBe(price)
  })

  test.each([["-1"], ["-0.000001"], [""], ["free"], ["NaN"], ["Infinity"], ["0x10"], ["1,5"], [null], [undefined]])("%p is none, and never zero", value => {
    expect(perMillion(value)).toBeNull()
  })

  test("takes off a discount", () => {
    expect(perMillion("0.0000002", 0.25)).toBe(0.15)
    expect(withPricing({ prompt: "0.0000002", completion: "0.000001", input_cache_read: "0.0000001", discount: 0.1 }).price).toEqual({ input: 0.18, cachedInput: 0.09, output: 0.9 })
  })

  test("without one of its two sides is unknown, and an unknown price of the cache stays unknown", () => {
    expect(withPricing({ prompt: "0.0000002" })).toMatchObject({ price: null, hasOtherPrices: false })
    expect(withPricing({ prompt: "-1", completion: "-1" }).price).toBeNull()
    expect(withPricing(null).price).toBeNull()
    expect(withPricing({ prompt: 0, completion: 0 }).price).toBeNull()
    expect(withPricing({ prompt: "0.000001", completion: "0.000002" }).price).toEqual({ input: 1, cachedInput: null, output: 2 })
  })

  test.each<[string, object, boolean]>([
    ["a fee for each request", { request: "0.01" }, true],
    ["no fee", { request: "0" }, false],
    ["reasoning at another price", { internal_reasoning: "0.00001" }, true],
    ["reasoning at the price of the output", { internal_reasoning: "0.000002" }, false],
    ["tiers", { overrides: [{ min_context: 200_000, prompt: "0.000002" }] }, true],
    ["no tiers", { overrides: [] }, false],
  ])("with %s: other prices are %p", (_, extra, hasOtherPrices) => {
    expect(withPricing({ prompt: "0.000001", completion: "0.000002", ...extra })).toMatchObject({ price: { input: 1, output: 2 }, hasOtherPrices })
  })
})

test("a model says what it can do, and what it does not say is unknown and not a no", () => {
  const [qwen, luna, free, auto] = read(...OPENROUTER_MODELS)
  expect(qwen).toEqual({ id: "qwen/qwen3.5-flash", name: "Qwen: Qwen3.5 Flash", contextLength: 1_000_000, maxOutputTokens: 65_536, inputModalities: ["text", "image"], outputModalities: ["text"], tools: true, structuredOutput: "schema", price: { input: 0.1, cachedInput: null, output: 0.4 }, hasOtherPrices: false, endsOn: null })
  expect(luna).toMatchObject({ price: { input: 0.1, cachedInput: 0.01, output: 0.5 }, hasOtherPrices: false })
  expect(free).toMatchObject({ tools: false, structuredOutput: "json", maxOutputTokens: null, price: { input: 0, output: 0 }, endsOn: "2027-02-01" })
  expect(auto).toMatchObject({ tools: null, structuredOutput: null, price: null })
})

test("broken fields and broken entries cost only themselves", () => {
  const strange = { id: "a/b", name: 5, context_length: "many", architecture: "text", top_provider: { max_completion_tokens: -1 }, supported_parameters: "tools", expiration_date: "soon", pricing: { prompt: 1, completion: "0.1" } }
  expect(read(strange, null, { name: "without an ID" }, 7)).toEqual([{ id: "a/b", name: null, contextLength: null, maxOutputTokens: null, inputModalities: null, outputModalities: null, tools: null, structuredOutput: null, price: null, hasOtherPrices: false, endsOn: null }])
})

test("the reported cost is what it charged, and unknown where the vendor behind it charges too", () => {
  const cost = openRouter.generation!.readCost!
  expect([cost({ cost: 0.0012 }), cost({ cost: 0 }), cost({ cost: 0.0001, is_byok: true }), cost({ cost: 0.0001, is_byok: false })]).toEqual([0.0012, 0, null, 0.0001])
  expect([cost({}), cost(null), cost({ cost: "1" }), cost(undefined)]).toEqual([null, null, null, null])
})
