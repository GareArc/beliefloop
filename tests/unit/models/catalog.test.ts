import { describe, expect, test } from "bun:test"
import { ActorKind } from "../../../contracts"
import { isAddress, parseModelCatalog } from "../../../src/modules/models"
import { type ModelOverrides, NO_OVERRIDES, selectModels } from "../../../src/modules/models/overrides"

const acme = { adapter: "openai-compatible", provider: "acme", baseUrl: "https://models.example.com/v1", model: "acme-medium", keyEnv: "ACME_KEY" }
const CONFIG = {
  profiles: {
    standard: { adapter: "deepseek", model: "deepseek-flash", keyEnv: "STANDARD_KEY" },
    extraction: { adapter: "deepseek", model: "deepseek-flash", keyEnv: "EXTRACTION_KEY", maxRequestBytes: 1_048_576 },
    expert: acme,
    local: { adapter: "transformers", model: "Xenova/multilingual-e5-small" },
  } as Record<string, object>,
  generation: "standard",
  embedding: "local",
  roles: { provider: "extraction" } as Record<string, string>,
}
const catalogOf = (config: object = CONFIG) => parseModelCatalog(JSON.stringify(config))
const select = (overrides: Partial<ModelOverrides>, config: object = CONFIG) => selectModels(catalogOf(config), { ...NO_OVERRIDES, ...overrides })

describe("the catalog", () => {
  test("it names every profile and one provider for each endpoint", () => {
    const { profiles, providers, unusable } = catalogOf()
    expect([...profiles.keys()].toSorted()).toEqual(["expert", "extraction", "standard"])
    expect([...providers.values()]).toEqual([
      { name: "deepseek", adapter: "deepseek", baseUrl: "https://api.deepseek.com", variables: ["STANDARD_KEY", "EXTRACTION_KEY"] },
      { name: "acme", adapter: "openai-compatible", baseUrl: acme.baseUrl, variables: ["ACME_KEY"] },
    ])
    expect(unusable).toEqual([])
  })

  test("a profile that nothing selects cannot stop the server, and says what is wrong", () => {
    const other = { ...acme, baseUrl: "https://other.example.com/v1" }
    const { unusable } = catalogOf({ ...CONFIG, profiles: { ...CONFIG.profiles, broken: { adapter: "magic" }, other } })
    expect(unusable.map(({ name }) => name)).toEqual(["broken", "other"])
    expect(unusable[1]!.problem).toContain("another endpoint")
  })

  test("two selected endpoints under one name are refused, because the key of one would go to the other", () => {
    const other = { ...acme, baseUrl: "https://other.example.com/v1" }
    expect(() => catalogOf({ ...CONFIG, profiles: { ...CONFIG.profiles, other }, roles: { skeptic: "expert", dream: "other" } })).toThrow("another endpoint")
    // A second address of DeepSeek, such as a proxy, takes a name of its own.
    const proxy = { adapter: "deepseek", model: "deepseek-flash", baseUrl: "https://proxy.example.com", keyEnv: "PROXY_KEY" }
    const withProxy = (own: object) => ({ ...CONFIG, profiles: { ...CONFIG.profiles, proxy: { ...proxy, ...own } }, roles: { dream: "proxy" } })
    expect(() => catalogOf(withProxy({}))).toThrow("another endpoint")
    expect(catalogOf(withProxy({ provider: "deepseek-proxy" })).providers.get("deepseek-proxy")).toMatchObject({ baseUrl: proxy.baseUrl, variables: ["PROXY_KEY"] })
  })
})

describe("the selection", () => {
  test("an assignment wins over models.yaml, and models.yaml over the default", () => {
    const { roleOf } = select({ generation: "expert", roles: { skeptic: "extraction" } })
    expect([ActorKind.Skeptic, ActorKind.Provider, ActorKind.Dream].map(role => [roleOf(role).name, roleOf(role).source])).toEqual([
      ["extraction", "assigned"],
      ["extraction", "built_in"],
      ["expert", "default"],
    ])
  })

  test("a changed profile keeps what nobody changed, and an added one takes the endpoint of its provider", () => {
    const { profiles } = select({
      profiles: { extraction: { provider: null, model: "deepseek-large", maxRequestBytes: null }, second: { provider: "acme", model: "acme-large", maxRequestBytes: null } },
      providers: { acme: { baseUrl: "https://eu.example.com/v1" } },
    })
    expect(profiles.get("extraction")).toMatchObject({ origin: "changed", profile: { model: "deepseek-large", maxRequestBytes: 1_048_576 } })
    expect(profiles.get("second")).toMatchObject({ origin: "added", profile: { name: "second", model: "acme-large", baseUrl: "https://eu.example.com/v1", maxRequestBytes: 262_144 } })
    expect(profiles.get("expert")!.profile.baseUrl).toBe("https://eu.example.com/v1")
  })

  test("nothing takes the place of a profile that a later models.yaml does not have", () => {
    const { expert: _, ...profiles } = CONFIG.profiles
    const { roleOf, orphans } = select({ roles: { skeptic: "expert", dream: "second" }, profiles: { second: { provider: "acme", model: "m", maxRequestBytes: null } } }, { ...CONFIG, profiles })
    expect([roleOf(ActorKind.Skeptic).profile, roleOf(ActorKind.Dream).profile]).toEqual([null, null])
    expect(orphans.map(({ name }) => name)).toEqual(["second"])
  })
})

test.each([
  ["https://models.example.com/v1", true],
  ["http://localhost:8080/v1", true],
  ["http://127.0.0.1/v1", true],
  ["http://models.example.com/v1", false],
  ["http://localhost.example.com/v1", false],
  ["https://key@models.example.com/v1", false],
  ["https://models.example.com/v1?key=1", false],
  ["ftp://models.example.com", false],
  ["models.example.com", false],
])("the address %s is allowed: %p", (address, isAllowed) => {
  expect(isAddress(address)).toBe(isAllowed)
})
