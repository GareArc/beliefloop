import { type ListedModel, ModelRole, type ModelSettings, UpdateModelSettings } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { describe, expect, test } from "vitest"
import {
  changeFor,
  findModels,
  isPaidSearch,
  keptRoles,
  priceText,
  providerNameFor,
  removalOf,
  rolesOf,
  searchChangeFor,
  searchProviders,
  tokensText,
  usersOf,
} from "@/features/model-providers/model-choice"

// Examples of the contract. The Skeptic has a model of its own, and the Provider has a built-in one.
const example = EXAMPLES.getModelSettings.response as ModelSettings
const settings: ModelSettings = { ...example, providers: [...example.providers, { ...example.providers[0]!, name: "router", origin: "added" }] }
const listed = EXAMPLES.listProviderModels.response.models as ListedModel[]

const ids = (query: string, order?: "name" | "price") => findModels(listed, query, order).map(({ id }) => id)
const price = (input: number, output: number) => priceText({ inputUsdPerMillion: input, cachedInputUsdPerMillion: null, outputUsdPerMillion: output })

const bytesOf = (...args: Parameters<typeof changeFor>) => Object.values(changeFor(...args).profiles!)[0]!.maxRequestBytes

describe("the change that makes a model active", () => {
  test("the default also covers what is built in, and leaves what an Admin assigned", () => {
    const change = changeFor(settings, "router", "qwen/qwen3.5-flash", { kind: "all" })
    expect(change).toEqual({
      profiles: { "qwen-qwen3-5-flash": { provider: "router", model: "qwen/qwen3.5-flash" } },
      generation: "qwen-qwen3-5-flash",
      roles: Object.fromEntries(settings.roles.filter(({ source }) => source === "built_in").map(({ role }) => [role, "qwen-qwen3-5-flash"])),
    })
    const kept = keptRoles(settings).map(({ role }) => role)
    expect(kept.length).toBeGreaterThan(0)
    for (const role of kept) expect(change.roles).not.toHaveProperty(role)
    expect(rolesOf(settings, { kind: "all" })).toEqual(Object.values(ModelRole).filter(role => !kept.includes(role)))
    expect(UpdateModelSettings.safeParse({ expectedVersion: 1, ...change }).success).toBe(true)
  })

  test("reading sources keeps its large requests at a built-in provider", () => {
    const large = settings.profiles.find(({ usedBy }) => usedBy.includes(ModelRole.Provider))!.maxRequestBytes
    expect(bytesOf(settings, "acme", "new", { kind: "all" })).toBe(large)
    expect(bytesOf(settings, "acme", "new", { kind: "some", roles: ["dream"] })).toBeUndefined()
    expect(bytesOf(settings, "router", "new", { kind: "all" })).toBeUndefined()
  })

  test("a task with a built-in model that has the model already keeps its own profile, and reading sources takes the largest one", () => {
    const small = { ...settings.profiles[0]!, name: "small", maxRequestBytes: 1_000 }
    const large = { ...small, name: "large", maxRequestBytes: 2_000 }
    const same = { provider: small.provider, model: small.model }
    const roles = settings.roles.map(role =>
      role.role === ModelRole.Provider
        ? { ...role, ...same, source: "built_in" as const, profile: "large" }
        : { ...role, ...same, source: "default" as const, profile: "small" },
    )
    const both: ModelSettings = { ...settings, profiles: [small, large], roles }
    const inUse = changeFor(both, same.provider, same.model, { kind: "all" })
    expect(inUse.generation).toBe("small")
    expect(inUse.roles).toBeUndefined()
    const chosen = changeFor(both, same.provider, same.model, { kind: "some", roles: ["provider", "dream"] })
    expect(chosen.roles).toEqual({ provider: "large", dream: "small" })
  })

  test("some tasks leave the default alone", () => {
    const change = changeFor(
      settings,
      "acme",
      "new",
      { kind: "some", roles: ["dream"] },
      { contextLength: 8000, maxOutputTokens: null, tools: null, structuredOutput: null },
    )
    expect(change).toEqual({
      profiles: { new: { provider: "acme", model: "new", limits: { contextLength: 8000, maxOutputTokens: null, tools: null, structuredOutput: null } } },
      roles: { dream: "new" },
    })
  })

  test("a model that is configured already is used again, and a built-in one is not changed", () => {
    const builtIn = settings.profiles.find(({ origin }) => origin === "built_in")!
    expect(changeFor(settings, builtIn.provider, builtIn.model, { kind: "some", roles: ["dream"] })).toEqual({ roles: { dream: builtIn.name } })
    const added = settings.profiles.find(({ origin }) => origin === "added")!
    expect(changeFor(settings, added.provider, added.model, { kind: "some", roles: ["dream"] })).toEqual({
      profiles: { [added.name]: { model: added.model } },
      roles: { dream: added.name },
    })
  })

  test("a taken name gets a number, and every name is one that the server takes", () => {
    const taken = settings.profiles[0]!.name
    expect(Object.keys(changeFor(settings, "acme", taken.toUpperCase(), { kind: "all" }).profiles!)).toEqual([`${taken}-2`])
    for (const model of ["3b", "模型", "a".repeat(80), "x/".repeat(30), "Qwen3:8B"]) {
      const [name] = Object.keys(changeFor(settings, "acme", model, { kind: "all" }).profiles!)
      expect(name).toMatch(/^[a-z][a-z0-9-]{0,39}$/)
    }
  })
})

test("a second provider of a kind gets another name, and a kind without a name gets one from its label", () => {
  const [deepseek, openrouter] = settings.providerKinds
  expect([providerNameFor(settings, deepseek!), providerNameFor(settings, openrouter!)]).toEqual(["deepseek-2", "openrouter"])
  expect(providerNameFor(settings, { ...openrouter!, defaultName: null, label: "Other (OpenAI-compatible)" })).toBe("other")
})

test("a provider goes with the models that an Admin added to it", () => {
  const provider = settings.profiles.find(({ origin }) => origin === "added")!.provider
  const names = settings.profiles.filter(profile => profile.provider === provider && profile.origin === "added").map(({ name }) => [name, null])
  expect(removalOf(settings, provider)).toEqual({ providers: { [provider]: null }, profiles: Object.fromEntries(names) })
  expect(removalOf(settings, "nobody")).toEqual({ providers: { nobody: null } })
  expect(usersOf(settings, "nobody")).toEqual([])
})

test("the search looks at names and IDs, and an unknown price comes last", () => {
  expect(ids("LARGE acme")).toEqual(["acme-large"])
  expect(ids(":free")).toEqual(["acme-open:free"])
  expect(ids("nothing")).toEqual([])
  expect(ids("", "price")).toEqual(["acme-open:free", "acme-medium", "acme-large", "acme-preview"])
})

test("an unknown price is never shown as free, and small prices are not rounded away", () => {
  expect([priceText(null), price(0, 0), price(0, 0.4), price(0.028, 1100)]).toEqual([
    "Price unknown",
    "Free",
    "$0.00 in · $0.40 out per 1M tokens",
    "$0.028 in · $1,100.00 out per 1M tokens",
  ])
  expect([tokensText(null), tokensText(512), tokensText(65_536), tokensText(1_050_000)]).toEqual([null, "512", "65.5K", "1.1M"])
})

describe("the model for the search", () => {
  const [local, acme] = [settings.embedding.builtIn, settings.providers.find(({ embeddingModels, baseUrl }) => baseUrl !== null && embeddingModels.length > 0)!]
  const [known] = acme.embeddingModels

  test("can come from every provider of embeddings that has what it needs", () => {
    expect(searchProviders(settings).map(({ name }) => name)).toEqual([acme.name, local.provider])
    const withoutKey = { ...settings, providers: settings.providers.map(each => ({ ...each, credential: { isSet: false, isReadable: true } })) }
    expect(searchProviders(withoutKey).map(({ name }) => name)).toEqual([local.provider])
  })

  test("is enough to start paid work only if it is a paid one that can be used", () => {
    const withSearchAt = (provider: string, problem: "key_missing" | null = null) => ({ ...settings, embedding: { ...settings.embedding, provider, problem } })
    expect([isPaidSearch(withSearchAt(acme.name)), isPaidSearch(withSearchAt(acme.name, "key_missing")), isPaidSearch(settings)]).toEqual([true, false, false])
  })

  test("needs its dimensions only if nobody knows them, and the built-in one is no choice", () => {
    expect(searchChangeFor(settings, acme.name, known!.model, "")).toEqual({ embedding: { provider: acme.name, model: known!.model } })
    expect(searchChangeFor(settings, acme.name, "other", "768")).toEqual({ embedding: { provider: acme.name, model: "other", dimensions: 768 } })
    for (const dimensions of ["", "0", "7.5", "many"]) expect(searchChangeFor(settings, acme.name, "other", dimensions)).toBeNull()
    expect(searchChangeFor(settings, acme.name, "", "768")).toBeNull()
    expect(searchChangeFor(settings, local.provider, local.model, "")).toEqual({ embedding: null })
  })
})
