import { describe, expect, test } from "bun:test"
import { ActorKind } from "@beliefloop/contracts"
import { createModelCatalog, LOCAL_EMBEDDING, type ModelDefaults } from "../../../src/infrastructure/models"
import { createEndpointPolicy } from "../../../src/modules/models"
import { ModelOverrides, NO_OVERRIDES, selectModels } from "../../../src/modules/models/overrides"

const acme = { adapter: "openai-compatible", provider: "acme", baseUrl: "https://models.example.com/v1", model: "acme-medium", keyEnv: "ACME_KEY" }
const CONFIG: ModelDefaults = {
  profiles: {
    standard: { adapter: "deepseek", model: "deepseek-flash", keyEnv: "STANDARD_KEY" },
    extraction: { adapter: "deepseek", model: "deepseek-flash", keyEnv: "EXTRACTION_KEY", maxRequestBytes: 1_048_576 },
    expert: acme,
  },
  generation: "standard",
  embedding: LOCAL_EMBEDDING,
  roles: { provider: "extraction" },
}
const NOTHING = { entered: null, listed: null }
const catalogOf = (config: ModelDefaults = CONFIG) => createModelCatalog(config)
const select = (overrides: Partial<ModelOverrides>, config: ModelDefaults = CONFIG) => selectModels(catalogOf(config), { ...NO_OVERRIDES, ...overrides })

describe("the catalog", () => {
  test("it names every profile and one provider for each endpoint", () => {
    const { profiles, providers } = catalogOf()
    expect([...profiles.keys()].toSorted()).toEqual(["expert", "extraction", "standard"])
    expect([...providers.values()]).toEqual([
      { name: "deepseek", label: "DeepSeek", adapter: "deepseek", baseUrl: "https://api.deepseek.com", needsKey: true, variables: ["STANDARD_KEY", "EXTRACTION_KEY"] },
      { name: "acme", label: "acme", adapter: "openai-compatible", baseUrl: acme.baseUrl, needsKey: true, variables: ["ACME_KEY"] },
      { name: "transformers.js", label: "On this server", adapter: "transformers", baseUrl: null, needsKey: false, variables: [] },
    ])
  })

  test("two endpoints under one name are refused, because the key of one would go to the other", () => {
    const other = { ...acme, baseUrl: "https://other.example.com/v1" }
    expect(() => catalogOf({ ...CONFIG, profiles: { ...CONFIG.profiles, other }, roles: { skeptic: "expert", dream: "other" } })).toThrow("another endpoint")
    // A second address of DeepSeek, such as a proxy, takes a name of its own.
    const proxy = { adapter: "deepseek", model: "deepseek-flash", baseUrl: "https://proxy.example.com", keyEnv: "PROXY_KEY" }
    const withProxy = (own: object): ModelDefaults => ({ ...CONFIG, profiles: { ...CONFIG.profiles, proxy: { ...proxy, ...own } }, roles: { dream: "proxy" } })
    expect(() => catalogOf(withProxy({}))).toThrow("another endpoint")
    expect(catalogOf(withProxy({ provider: "deepseek-proxy" })).providers.get("deepseek-proxy")).toMatchObject({ baseUrl: proxy.baseUrl, variables: ["PROXY_KEY"] })
  })
})

describe("the selection", () => {
  test("an assignment wins over a built-in one, and that over the default", () => {
    const { roleOf } = select({ generation: "expert", roles: { skeptic: "extraction" } })
    expect([ActorKind.Skeptic, ActorKind.Provider, ActorKind.Dream].map(role => [roleOf(role).name, roleOf(role).source])).toEqual([
      ["extraction", "assigned"],
      ["extraction", "built_in"],
      ["expert", "default"],
    ])
  })

  test("a changed profile keeps what nobody changed, and an added one takes the endpoint of its provider", () => {
    const { profiles } = select({
      profiles: { extraction: { provider: null, model: "deepseek-large", maxRequestBytes: null, ...NOTHING }, second: { provider: "acme", model: "acme-large", maxRequestBytes: null, ...NOTHING } },
      providers: { acme: { baseUrl: "https://eu.example.com/v1" } },
    })
    expect(profiles.get("extraction")).toMatchObject({ origin: "changed", profile: { model: "deepseek-large", maxRequestBytes: 1_048_576 } })
    expect(profiles.get("second")).toMatchObject({ origin: "added", profile: { name: "second", model: "acme-large", baseUrl: "https://eu.example.com/v1", maxRequestBytes: 262_144 } })
    expect(profiles.get("expert")!.profile.baseUrl).toBe("https://eu.example.com/v1")
  })

  test("nothing takes the place of a profile that a later version does not have", () => {
    const { expert: _, ...profiles } = CONFIG.profiles
    const { roleOf, orphans } = select({ roles: { skeptic: "expert", dream: "second" }, profiles: { second: { provider: "acme", model: "m", maxRequestBytes: null, ...NOTHING } } }, { ...CONFIG, profiles })
    expect([roleOf(ActorKind.Skeptic).profile, roleOf(ActorKind.Dream).profile]).toEqual([null, null])
    expect(orphans.map(({ name }) => name)).toEqual(["second"])
  })
})

test.each([
  // Built in, or where the adapter goes without an address.
  ["https://models.example.com/v1", true],
  ["https://Models.Example.com:443/v1/", true],
  ["https://api.deepseek.com", true],
  // Approved by the operator.
  ["http://localhost:8080/v1", true],
  ["http://localhost:8081/v1", false],
  ["http://127.0.0.1:8080/v1", false],
  ["http://models.example.com/v1", false],
  ["https://models.example.com", false],
  ["https://models.example.com/v1/other", false],
  ["https://models.example.com/v1/../v2", false],
  ["https://eu.models.example.com/v1", false],
  ["https://models.example.com.evil.example/v1", false],
  ["https://key@models.example.com/v1", false],
  ["https://models.example.com/v1?key=1", false],
  ["ftp://models.example.com", false],
  ["models.example.com", false],
  ["", false],
])("the address %s is approved: %p", (address, isApproved) => {
  expect(createEndpointPolicy(catalogOf(), ["http://localhost:8080/v1/"]).isApproved(address)).toBe(isApproved)
})

test("settings that an earlier version stored are read as they are, without added providers and with nothing known about a model", () => {
  const stored = {
    generation: "chosen",
    roles: { skeptic: "expert" },
    profiles: { chosen: { provider: "acme", model: "acme-large", maxRequestBytes: null } },
    providers: { acme: { baseUrl: "https://eu.models.example.com/v1" } },
    concurrentCalls: 2,
    prices: { "acme/acme-large": { input: 1, cachedInput: null, output: 2 } },
  }
  const values = ModelOverrides.parse(JSON.parse(JSON.stringify(stored)))
  expect(values).toEqual({ ...stored, added: {}, embedding: null, profiles: { chosen: { ...stored.profiles.chosen, ...NOTHING } } })
  const { roleOf } = select(values)
  expect(roleOf(ActorKind.Investigator).profile).toMatchObject({ provider: "acme", model: "acme-large", baseUrl: "https://eu.models.example.com/v1", tools: null })
  expect(roleOf(ActorKind.Skeptic).profile).toMatchObject({ name: "expert" })
})

describe("the embedding", () => {
  const remote = { provider: "acme", model: "acme-embed", dimensions: 8 }
  test("is the built-in one until an Admin chooses another, at the address that its provider has now", () => {
    expect(select({}).embedding).toMatchObject({ source: "built_in", profile: { provider: "transformers.js", baseUrl: null, dimensions: 384 } })
    const { embedding } = select({ embedding: remote, providers: { acme: { baseUrl: "https://eu.example.com/v1" } } })
    expect(embedding).toMatchObject({ source: "assigned", profile: { ...remote, adapter: "openai-compatible", baseUrl: "https://eu.example.com/v1" } })
  })
})
