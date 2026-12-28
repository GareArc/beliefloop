import { describe, expect, test } from "bun:test"
import { ActorKind, OperationErrorCode } from "@beliefloop/contracts"
import { createModels, parseModelConfig } from "../../../src/infrastructure/models"
import { ConfigurationError } from "../../../src/shared/config"
import { accepted, ENVIRONMENT, execution, fakeVendor, models, request, SECRET } from "./support"

const vendor = fakeVendor()
const VALID = {
  profiles: {
    standard: { adapter: "deepseek", model: "m", keyEnv: "STANDARD_KEY" },
    local: { adapter: "transformers", model: "Xenova/multilingual-e5-small" },
  } as Record<string, unknown>,
  generation: "standard",
  embedding: "local",
}
const remote = { adapter: "openai-compatible", provider: "acme", baseUrl: "https://models.test/v1", model: "m", keyEnv: "KEY" }

function diagnostic(config: object | string): string {
  try {
    parseModelConfig(typeof config === "string" ? config : JSON.stringify(config))
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError)
    return (error as Error).message
  }
  throw new Error("Expected the configuration to be rejected")
}
const withStandard = (profile: unknown) => ({ ...VALID, profiles: { ...VALID.profiles, standard: profile } })

describe("configuration", () => {
  test("the committed models.yaml is valid and reports its missing key by name", async () => {
    const config = parseModelConfig(await Bun.file(new URL("../../../models.yaml", import.meta.url)).text())
    expect(createModels(config, {}).missingSecrets).toEqual(["DEEPSEEK_API_KEY"])
  })

  test.each([
    ["unknown profile", { ...VALID, generation: "nope" }, 'unknown profile "nope"'],
    ["inherited property as a profile", { ...VALID, generation: "constructor" }, "unknown profile"],
    ["unknown adapter", withStandard({ adapter: "magic", model: "m" }), "adapter"],
    ["embedding adapter for generation", { ...VALID, generation: "local" }, "adapter"],
    ["generation adapter for embedding", { ...VALID, embedding: "standard" }, "adapter"],
    ["unknown local model", { ...VALID, profiles: { ...VALID.profiles, local: { adapter: "transformers", model: "x" } } }, "model"],
    ["a key in place of its variable", withStandard({ adapter: "deepseek", model: "m", keyEnv: SECRET }), "keyEnv"],
    ["an inline key", withStandard({ adapter: "deepseek", model: "m", keyEnv: "K", apiKey: SECRET }), "apiKey"],
    ["credentials in the URL", withStandard({ ...remote, baseUrl: `https://me:${SECRET}@models.test` }), "baseUrl"],
    ["a token in the query", withStandard({ ...remote, baseUrl: `https://models.test?key=${SECRET}` }), "baseUrl"],
    ["no provider name", withStandard({ ...remote, provider: undefined }), "provider"],
    ["remote embedding without dimensions", { ...VALID, embedding: "remote", profiles: { ...VALID.profiles, remote } }, "dimensions"],
    ["unknown role", { ...VALID, roles: { oracle: "standard" } }, "oracle"],
    ["no concurrency", { ...VALID, concurrentCalls: 0 }, "concurrentCalls"],
    ["broken YAML", `profiles: { a: "${SECRET}`, "YAML"],
    ["empty file", "", "models"],
  ])("rejects %s", (_, config, expected) => {
    const message = diagnostic(config)
    expect(message).toContain(expected)
    expect(message).not.toContain(SECRET)
  })

  test("a profile that nothing selects is neither validated nor needs its key", () => {
    const profiles = { ...VALID.profiles, unused: { adapter: "magic" }, spare: remote }
    const { missingSecrets } = createModels(parseModelConfig(JSON.stringify({ ...VALID, profiles })), ENVIRONMENT)
    expect(missingSecrets).toEqual([])
  })
})

describe("selection", () => {
  test("overriding only Investigator leaves the other roles and the embedding alone", async () => {
    const plain = models(vendor.url)
    const overridden = models(vendor.url, { roles: "{ investigator: expert }" })
    expect(overridden.embedding.space).toEqual(plain.embedding.space)
    for (const role of Object.values(ActorKind)) {
      const { context, started, ended } = execution()
      vendor.reply(accepted())
      await overridden.generation(role).generate(request, context)
      const isInvestigator = role === ActorKind.Investigator
      expect(vendor.received.at(-1)!.body.model).toBe(isInvestigator ? "expert-1" : "deepseek-flash")
      expect(started()[0].model.profile).toBe(isInvestigator ? "expert" : "standard")
      expect(ended()[0].model.model).toBe(isInvestigator ? "acme/served" : "deepseek/served")
    }
  })

  test.each([undefined, "", " "])("a missing selected secret (%p) fails its capability and nothing else", async value => {
    const environment = { STANDARD_KEY: SECRET, EXPERT_KEY: value }
    const bound = models(vendor.url, { roles: "{ investigator: expert }", environment })
    expect(bound.missingSecrets).toEqual(["EXPERT_KEY", "EMBED_KEY"])
    const calls = vendor.received.length
    const { context, trace } = execution()

    const failing = bound.generation(ActorKind.Investigator).generate(request, context)
    const profile = { profile: "expert", provider: "acme", model: "expert-1" }
    await expect(failing).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured, message: "EXPERT_KEY is not set", profile })
    await expect(bound.embedding.embed(["a"], context)).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured })
    expect(vendor.received).toHaveLength(calls)
    expect(trace.events).toEqual([])
    expect(context.allowance.remaining().modelCalls).toBe(7)

    vendor.reply(accepted())
    expect(await bound.generation(ActorKind.Dream).generate(request, context)).toMatchObject({ type: "output" })
  })
})
