// The vendors as the gateway uses them. SIMULATED: they answer on localhost. Nothing here says that a real one works.
import { describe, expect, test } from "bun:test"
import { ActorKind, OperationErrorCode } from "@beliefloop/contracts"
import { createModelCatalog, createModels, LOCAL_EMBEDDING, type ModelDefaults, PROVIDERS } from "../../../src/infrastructure/models"
import { cannotServe, createEndpointPolicy, UNKNOWN_CAPABILITIES } from "../../../src/modules/models"
import { accepted, completion, execution, fakeVendor, LOOKUP, request, status } from "./support"

type Profile = ModelDefaults["profiles"][string]
const configOf = (adapter: string, model: string, baseUrl: string, extra: Partial<Profile> = {}): ModelDefaults => ({ profiles: { one: { adapter, provider: "one", model, baseUrl, keyEnv: "ONE_KEY", ...extra } }, generation: "one", embedding: LOCAL_EMBEDDING })
const KEYS = { ONE_KEY: "sk-one" }
const gatewayOf = (adapter: string, model: string, url: string, extra?: Partial<Profile>) => createModels(configOf(adapter, model, url, extra), KEYS).generation(ActorKind.Dream)

describe("what each vendor is sent", () => {
  test("OpenAI gets the limit under its present name, the schema and the tools", async () => {
    const vendor = fakeVendor()
    vendor.reply(accepted())
    await gatewayOf("openai", "gpt-6-luna", vendor.url).generate({ ...request, tools: [LOOKUP] }, execution().context)
    const { body, headers } = vendor.received[0]!
    expect(body).toMatchObject({ model: "gpt-6-luna", max_completion_tokens: 100, response_format: { type: "json_schema" }, tools: [{ function: { name: "lookup" } }] })
    expect(body).not.toHaveProperty("max_tokens")
    expect(headers.get("authorization")).toBe("Bearer sk-one")
  })

  test("Qwen does not think, promises JSON, and reads the schema in its one system message", async () => {
    const vendor = fakeVendor()
    vendor.reply(accepted())
    await gatewayOf("qwen", "qwen3.5-flash", vendor.url).generate(request, execution().context)
    const { body } = vendor.received[0]!
    expect(body).toMatchObject({ enable_thinking: false, response_format: { type: "json_object" }, max_tokens: 100 })
    const system = body.messages.filter(({ role }: { role: string }) => role === "system")
    expect(system).toHaveLength(1)
    expect(system[0].content).toStartWith("Answer in JSON")
    expect(system[0].content).toContain('"answer"')
  })

  test("OpenRouter may only choose a vendor that supports everything, and is offered no other model", async () => {
    const vendor = fakeVendor()
    vendor.reply(accepted({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.5 }))
    const { context, ended } = execution()
    await gatewayOf("openrouter", "qwen/qwen3.5-flash", vendor.url).generate(request, context)
    const { body } = vendor.received[0]!
    expect(body.provider).toEqual({ require_parameters: true })
    expect([body.models, body.route]).toEqual([undefined, undefined])
    expect(ended()[0].model.reportedCost).toBe(0.5)
  })

  test("a server of our own gets no key if it has none", async () => {
    const vendor = fakeVendor()
    vendor.reply(accepted())
    await gatewayOf("self-hosted", "qwen3:8b", vendor.url, { keyEnv: null, tools: true }).generate(request, execution().context)
    expect(vendor.received[0]!.headers.get("authorization")).toBeNull()
  })

  test("JSON that does not follow the schema is refused, whatever the vendor promised", async () => {
    const vendor = fakeVendor()
    vendor.reply(completion({ content: '{"other":1}' }))
    await expect(gatewayOf("qwen", "qwen-flash", vendor.url).generate(request, execution().context)).rejects.toMatchObject({ code: OperationErrorCode.MalformedOutput })
  })
})

describe("the output that is asked for", () => {
  const ask = async (extra: Partial<Profile>, maxOutputTokens: number) => {
    const vendor = fakeVendor()
    vendor.reply(accepted())
    const { context, started } = execution()
    await gatewayOf("openai-compatible", "m", vendor.url, extra).generate({ ...request, maxOutputTokens }, context)
    const sent = vendor.received[0]!.body.max_tokens
    expect(JSON.stringify(started()[0])).toContain(`"maxOutputTokens":${sent}`)
    return sent
  }
  test("is what the role asks for, or what the model can write or has room for", async () => {
    expect(await ask({}, 393_216)).toBe(393_216)
    expect(await ask({ maxOutputTokens: 8_000 }, 393_216)).toBe(8_000)
    expect(await ask({ maxOutputTokens: 8_000 }, 500)).toBe(500)
    const room = await ask({ contextLength: 32_000 }, 393_216)
    expect(room).toBeGreaterThan(31_000)
    expect(room).toBeLessThan(32_000)
  })
})

describe("failures", () => {
  test.each<[string, number, object, OperationErrorCode, number]>([
    ["OpenRouter without credit", 402, { error: { code: 402, message: "Insufficient credits" } }, OperationErrorCode.Misconfigured, 1],
    ["OpenAI without credit", 429, { error: { code: "credit_balance_exhausted", type: "insufficient_quota", message: "" } }, OperationErrorCode.Misconfigured, 1],
    ["OpenAI over the limit of a project", 429, { error: { code: "project_spend_limit_exceeded", message: "" } }, OperationErrorCode.Misconfigured, 1],
    ["Alibaba with an open bill", 400, { error: { code: "Arrearage", message: "" } }, OperationErrorCode.Misconfigured, 1],
    ["a rate limit", 429, { error: { code: 429, message: "" } }, OperationErrorCode.Unavailable, 3],
    ["a failure of the vendor behind OpenRouter in a successful answer", 200, { error: { code: 502, message: "" } }, OperationErrorCode.Unavailable, 3],
    ["a refused key in a successful answer", 200, { error: { code: 401, message: "" } }, OperationErrorCode.Misconfigured, 1],
  ])("%s", async (_, code, body, expected, calls) => {
    const vendor = fakeVendor()
    vendor.reply(...Array.from({ length: 3 }, () => status(code, body)))
    await expect(gatewayOf("openrouter", "m", vendor.url).generate(request, execution().context)).rejects.toMatchObject({ code: expected })
    expect(vendor.received).toHaveLength(calls)
  })
})

test("a role that needs tools or JSON is only refused a model that is known to lack them", () => {
  const all = [ActorKind.Provider, ActorKind.Investigator, ActorKind.Skeptic, ActorKind.Dream, "assistant"] as const
  const kept = (capabilities: object) => all.filter(role => cannotServe(role, { ...UNKNOWN_CAPABILITIES, ...capabilities }))
  expect(kept({})).toEqual([])
  expect(kept({ tools: false })).toEqual(["investigator", "skeptic", "assistant"])
  expect(kept({ structuredOutput: "none" })).toEqual([...all])
  expect(kept({ tools: true, structuredOutput: "json" })).toEqual([])
})

test("the address of a vendor works for its own kind, and any other one needs the operator", () => {
  const { isApproved, addresses } = createEndpointPolicy(createModelCatalog(configOf("deepseek", "m", "https://api.deepseek.com")), ["http://ollama:11434/v1"])
  for (const [adapter, url, expected] of [
    ["openai", "https://api.openai.com/v1", true],
    ["openrouter", "https://openrouter.ai/api/v1/", true],
    ["qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1", true],
    ["qwen", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", true],
    ["qwen", "https://api.openai.com/v1", false],
    ["openai-compatible", "https://api.openai.com/v1", false],
    ["openai", "http://api.openai.com/v1", false],
    ["openai", "https://api.openai.com.example.com/v1", false],
    ["self-hosted", "http://ollama:11434/v1", true],
    ["self-hosted", "http://localhost:11434/v1", false],
    ["qwen", "https://ws-1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1", false],
  ] as const) expect([adapter, url, isApproved(url, adapter)]).toEqual([adapter, url, expected])
  expect(addresses).toEqual(["http://ollama:11434/v1", "https://api.deepseek.com"].toSorted())
  expect([...PROVIDERS.values()].filter(({ defaultBaseUrl, isLocal }) => defaultBaseUrl === null && !isLocal).map(({ id }) => id)).toEqual(["self-hosted", "openai-compatible"])
})
