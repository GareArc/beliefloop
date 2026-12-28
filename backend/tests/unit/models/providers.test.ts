import { afterAll, describe, expect, test } from "bun:test"
import { ActorKind, OperationErrorCode } from "@beliefloop/contracts"
import { createModelCatalog, createModelDirectory, createModels, createModelsFrom, createProviderRegistry, LOCAL_EMBEDDING, type ModelDefaults, type ModelSource, PROVIDERS } from "../../../src/infrastructure/models"
import { local } from "../../../src/infrastructure/models/providers/local"
import { NAMED_MODELS } from "../../../src/infrastructure/models/providers/openai-compatible"
import { OPEN_GATE } from "../../../src/shared/paid-calls"
import { mockProvider } from "../../mock-provider"
import { accepted, completion, execution, fakeVendor, LOOKUP, models, request } from "./support"

const STUDIO = { adapter: "mock", provider: "studio", model: "mock-1", keyEnv: "MOCK_KEY" }
const CONFIG: ModelDefaults = { profiles: { standard: STUDIO }, generation: "standard", embedding: LOCAL_EMBEDDING }
const KEYS = { MOCK_KEY: "sk-mock" }

describe("a provider that this version does not know", () => {
  const mock = mockProvider()
  // The only one beside the search on this server. No vendor is needed for the platform to work.
  const only = createProviderRegistry([mock.provider, local])

  test("works for every role as soon as it is registered, with its own usage and cost", async () => {
    const { generation } = createModels(CONFIG, KEYS, OPEN_GATE, only)
    const { context, ended } = execution()
    for (const role of [ActorKind.Investigator, ActorKind.Dream]) {
      expect(await generation(role).generate(request, context)).toMatchObject({ type: "output", output: { answer: "yes" }, usage: { totalTokens: 10 } })
    }
    expect(mock.calls).toEqual(Array(2).fill({ provider: "studio", baseUrl: "https://mock.example.com", apiKey: "sk-mock", model: "mock-1" }))
    // Nobody entered a price, so there is no estimate, and never one of zero. What the vendor charged is another field.
    expect(ended()[0].model).toEqual({ model: "studio/mock-1", usage: { inputTokens: 7, cachedInputTokens: null, outputTokens: 3, reasoningTokens: null, totalTokens: 10 }, reportedCost: 0.25 })
  })

  test("what it cannot do is refused before a call", async () => {
    const { generation } = createModels(CONFIG, KEYS, OPEN_GATE, only)
    const before = mock.calls.length
    await expect(generation(ActorKind.Investigator).generate({ ...request, tools: [LOOKUP] }, execution().context)).rejects.toMatchObject({ code: OperationErrorCode.UnsupportedCapability })
    expect(mock.calls).toHaveLength(before)
  })

  test("another one can take its place without a change of who calls", async () => {
    const vendor = fakeVendor()
    vendor.reply(accepted())
    const both = createProviderRegistry([...PROVIDERS.values(), mock.provider])
    const moved = { ...CONFIG, profiles: { standard: { ...STUDIO, adapter: "openai-compatible", baseUrl: vendor.url } } }
    for (const config of [CONFIG, moved]) {
      const { generation } = createModels(config, KEYS, OPEN_GATE, both)
      expect(await generation(ActorKind.Dream).generate(request, execution().context)).toMatchObject({ output: { answer: "yes" } })
    }
    expect(vendor.received).toHaveLength(1)
  })

  test("without its definition the configuration is refused, and two cannot share an ID", () => {
    expect(() => createModels(CONFIG, KEYS)).toThrow("adapter")
    expect(() => createProviderRegistry([mock.provider, mock.provider])).toThrow("same ID")
  })

  test("one without a list of models is not asked for it, and still works with a typed name", async () => {
    expect(await createModelDirectory(only).check({ adapter: "mock", baseUrl: "http://127.0.0.1:1", apiKey: "sk-mock" })).toMatchObject({ outcome: "no_list", httpStatus: null, isKeyValid: null, models: null })
  })
})

test.each([Number.NaN, -1, Number.POSITIVE_INFINITY, null])("a reported cost of %p is unknown and breaks nothing", async cost => {
  const providers = createProviderRegistry([mockProvider({ readCost: () => cost }).provider, local])
  const { generation } = createModels(CONFIG, KEYS, OPEN_GATE, providers)
  const { context, ended } = execution()
  await generation(ActorKind.Dream).generate(request, context)
  expect(ended()[0].model).not.toHaveProperty("reportedCost")
})

test.each([...PROVIDERS.values()].flatMap(({ id, generation }) => (generation ? [[id, generation] as const] : [])))("%s sends through the fetch that it is given, to its own address with its own key", async (_, generation) => {
  const sent: Request[] = []
  const fetch = Object.assign(async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    sent.push(new Request(input as string, init))
    return completion({ content: "yes" })(sent.at(-1)!)
  }, { preconnect: () => {} })
  const connect = (baseUrl: string, apiKey: string) => generation.connect({ provider: "one", baseUrl, apiKey, model: "m", structuredOutput: null, fetch })
  const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "Hello" }] }]
  // Made at the same time, so nothing that they share could tell them apart.
  const clients = [connect("https://one.example.com/v1", "sk-one"), connect("https://two.example.com/v1", "sk-two")]
  await Promise.all(clients.map(client => client.doGenerate({ prompt } as never)))
  expect(sent.map(({ url, headers }) => [new URL(url).host, headers.get("authorization")])).toEqual([["one.example.com", "Bearer sk-one"], ["two.example.com", "Bearer sk-two"]])
})

test("a list keeps what it can read, invents nothing, and no list is told apart from an empty one", () => {
  const { read } = NAMED_MODELS
  expect(read({ data: [{ id: "a", price: 0 }, { name: "no id" }, null, { id: "" }] })).toEqual([
    { id: "a", name: null, price: null, hasOtherPrices: false, endsOn: null, contextLength: null, maxOutputTokens: null, inputModalities: null, outputModalities: null, tools: null, structuredOutput: null },
  ])
  expect([read({ data: [] }), read({ models: [] }), read(null), read("text")]).toEqual([[], null, null, null])
})

test("a call that was sent ends with what it began with, and the next one uses the change", async () => {
  const mock = mockProvider()
  const providers = createProviderRegistry([mock.provider, local])
  const { generation: standard } = createModelCatalog(CONFIG, providers).config
  const noEmbedding = () => Promise.reject(new Error("No embedding is asked"))
  let present = { model: "before", apiKey: "sk-before" }
  const source: ModelSource = {
    resolve: async () => ({ profile: { ...standard, model: present.model }, apiKey: present.apiKey, concurrentCalls: 2, priceOf: () => null }),
    embedding: noEmbedding,
    embeddingsLike: noEmbedding,
    embeddingBinding: noEmbedding,
  }
  const platform = createModelsFrom(source, { concurrentCalls: 2, missingSecrets: [] }, OPEN_GATE, providers)
  afterAll(() => platform.close())
  const gateway = platform.generation(ActorKind.Dream)
  const [sent, release] = [Promise.withResolvers<void>(), Promise.withResolvers<string>()]
  mock.answers.push(() => {
    sent.resolve()
    return release.promise
  })
  const [first, second] = [execution(), execution()]
  const running = gateway.generate(request, first.context)
  await sent.promise
  present = { model: "after", apiKey: "sk-after" }
  await gateway.generate(request, second.context)
  release.resolve('{"answer":"late"}')
  expect(await running).toMatchObject({ output: { answer: "late" } })
  expect(mock.calls.map(({ model, apiKey }) => [model, apiKey])).toEqual([["before", "sk-before"], ["after", "sk-after"]])
  expect([first.ended()[0].model.model, second.ended()[0].model.model]).toEqual(["studio/before", "studio/after"])
})

test("a call with an unknown price or without usage still counts against the hard limit of a run", async () => {
  const vendor = fakeVendor()
  const { generation } = models(vendor.url)
  const { context, ended } = execution({ budget: { maxModelCalls: 2 } })
  vendor.reply(accepted(), accepted(undefined), accepted())
  await generation(ActorKind.Dream).generate(request, context)
  await generation(ActorKind.Dream).generate(request, context)
  await expect(generation(ActorKind.Dream).generate(request, context)).rejects.toMatchObject({ code: OperationErrorCode.BudgetExhausted })
  expect(vendor.received).toHaveLength(2)
  for (const { model } of ended()) expect([model.estimatedCost, model.reportedCost]).toEqual([undefined, undefined])
})
