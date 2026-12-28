import { describe, expect, test } from "bun:test"
import { ActorKind, OperationErrorCode } from "@beliefloop/contracts"
import { createModelCatalog, createModels, DEFAULT_MODELS, LOCAL_EMBEDDING, type ModelDefaults } from "../../../src/infrastructure/models"
import { ConfigurationError } from "../../../src/shared/config"
import { accepted, execution, fakeVendor, models, request, SECRET } from "./support"

const vendor = fakeVendor()
const standard = { adapter: "deepseek", model: "m", keyEnv: "STANDARD_KEY" }
const VALID: ModelDefaults = { profiles: { standard }, generation: "standard", embedding: LOCAL_EMBEDDING }
const remote = { adapter: "openai-compatible", provider: "acme", baseUrl: "https://models.test/v1", model: "m", keyEnv: "KEY" }
const withStandard = (profile: ModelDefaults["profiles"][string]) => ({ ...VALID, profiles: { standard: profile } })

function diagnostic(defaults: ModelDefaults): string {
  try {
    createModelCatalog(defaults)
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError)
    return (error as Error).message
  }
  throw new Error("Expected the defaults to be rejected")
}

describe("the defaults", () => {
  test("those of this version need one key for the roles, and none for the search", () => {
    expect(createModels(DEFAULT_MODELS, {}).missingSecrets).toEqual(["DEEPSEEK_API_KEY"])
    expect(createModelCatalog(DEFAULT_MODELS).config.embedding).toMatchObject({ provider: "transformers.js", baseUrl: null, keyEnv: null, dimensions: 384 })
  })

  test.each<[string, ModelDefaults, string]>([
    ["an unknown profile", { ...VALID, generation: "nope" }, 'no profile "nope"'],
    ["an inherited property as a profile", { ...VALID, generation: "constructor" }, "no profile"],
    ["an unknown profile for a role", { ...VALID, roles: { dream: "nope" } }, "dream"],
    ["an unknown adapter", withStandard({ ...standard, adapter: "magic" }), 'no adapter "magic"'],
    ["a provider of embeddings for a role", withStandard(LOCAL_EMBEDDING), "no adapter"],
    ["a provider of text for the embedding", { ...VALID, embedding: standard }, "no adapter"],
    ["an unknown local model", { ...VALID, embedding: { ...LOCAL_EMBEDDING, model: "x" } }, "dimensions"],
    ["a remote embedding without dimensions", { ...VALID, embedding: remote }, "dimensions"],
    ["credentials in the URL", withStandard({ ...remote, baseUrl: `https://me:${SECRET}@models.test` }), "baseUrl"],
    ["a token in the query", withStandard({ ...remote, baseUrl: `https://models.test?key=${SECRET}` }), "baseUrl"],
    ["no provider name", withStandard({ ...remote, provider: undefined }), "provider"],
  ])("%s is refused", (_, defaults, expected) => {
    const message = diagnostic(defaults)
    expect(message).toContain(expected)
    expect(message).not.toContain(SECRET)
  })
})

describe("selection", () => {
  test("overriding only Investigator leaves the other roles and the embedding alone", async () => {
    const plain = models(vendor.url)
    const overridden = models(vendor.url, { roles: { investigator: "expert" } })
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
    const bound = models(vendor.url, { roles: { investigator: "expert" }, environment })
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
