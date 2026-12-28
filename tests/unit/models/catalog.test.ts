import { describe, expect, test } from "bun:test"
import { ActorKind } from "../../../contracts"
import { createEndpointPolicy, parseModelCatalog } from "../../../src/modules/models"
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
    expect(profiles.get("expert")!.profile).toMatchObject({ baseUrl: "https://eu.example.com/v1" })
  })

  test("nothing takes the place of a profile that a later models.yaml does not have", () => {
    const { expert: _, ...profiles } = CONFIG.profiles
    const { roleOf, orphans } = select({ roles: { skeptic: "expert", dream: "second" }, profiles: { second: { provider: "acme", model: "m", maxRequestBytes: null } } }, { ...CONFIG, profiles })
    expect([roleOf(ActorKind.Skeptic).profile, roleOf(ActorKind.Dream).profile]).toEqual([null, null])
    expect(orphans.map(({ name }) => name)).toEqual(["second"])
  })
})

test.each([
  // In models.yaml, or where the adapter goes without an address.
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

describe("command-line tools", () => {
  const installation = { driver: "claude-code", executable: "/opt/tools/claude", home: "/var/lib/tools/claude" }
  const claude = { adapter: "cli", driver: "claude-code", model: "claude-sonnet-5-6" }
  const withTool = (own: object = {}, more: object = {}) => ({ ...CONFIG, profiles: { ...CONFIG.profiles, claude: { ...claude, ...own } }, installations: { "claude-code": installation }, roles: { dream: "claude" }, ...more })

  test("a profile carries its installation, and no address or key", () => {
    const { profiles, providers } = catalogOf(withTool())
    expect(profiles.get("claude")).toMatchObject({ provider: "claude-code", model: "claude-sonnet-5-6", installation, tools: true })
    expect([...providers.keys()]).toEqual(["deepseek", "acme"])
    expect(select({}, withTool()).roleOf(ActorKind.Dream)).toMatchObject({ name: "claude", source: "built_in" })
  })

  test("a second account of one tool is an installation of its own", () => {
    const { profiles } = catalogOf(withTool({ installation: "second" }, { installations: { second: { ...installation, home: "/var/lib/tools/second" } } }))
    expect(profiles.get("claude")).toMatchObject({ provider: "second", installation: { home: "/var/lib/tools/second" } })
  })

  test.each([
    ["a base URL", { baseUrl: "https://models.example.com" }, "baseUrl"],
    ["a key", { keyEnv: "CLAUDE_KEY" }, "keyEnv"],
    ["arguments", { args: ["--dangerously"] }, "args"],
    ["an unknown driver", { driver: "magic" }, "driver"],
    ["an installation that nobody described", { installation: "elsewhere" }, 'installations has no "elsewhere"'],
    ["Codex", { driver: "codex" }, 'the driver "codex" cannot be used'],
    ["Antigravity", { driver: "antigravity" }, 'the driver "antigravity" cannot be used'],
  ])("%s in a selected profile stops the start, and in any other one only that profile", (_, own, message) => {
    expect(() => catalogOf(withTool(own))).toThrow(message)
    const { unusable } = catalogOf(withTool(own, { roles: {} }))
    expect(unusable).toMatchObject([{ name: "claude", problem: expect.stringContaining(message) }])
  })

  test("an installation needs absolute paths, the driver of its profile and a name that no address has", () => {
    expect(() => catalogOf(withTool({}, { installations: { "claude-code": { ...installation, executable: "claude" } } }))).toThrow("absolute path")
    expect(() => catalogOf(withTool({}, { installations: { "claude-code": { ...installation, driver: "codex" } } }))).toThrow('is for the driver "codex"')
    expect(() => catalogOf(withTool({ installation: "acme" }, { installations: { acme: installation }, roles: { dream: "claude", skeptic: "expert" } }))).toThrow("is the name of an address and of an installation")
  })

  test("a stored change of a profile that is a tool by now takes it out until somebody removes the change, and nobody can add one", () => {
    const { profiles, orphans } = select({ profiles: { claude: { provider: null, model: "other", maxRequestBytes: null }, more: { provider: "claude-code", model: "m", maxRequestBytes: null } } }, withTool())
    // The change is an Admin's wish for another model, so it is neither obeyed nor passed over in silence.
    expect(profiles.get("claude")).toBeUndefined()
    expect(orphans.map(({ name }) => name).toSorted()).toEqual(["claude", "more"])
  })
})

test("the models.yaml of the image needs no command-line tool", async () => {
  const text = await Bun.file(new URL("../../../models.yaml", import.meta.url)).text()
  const { profiles, unusable } = parseModelCatalog(text)
  expect(unusable).toEqual([])
  expect([...profiles.values()].filter(({ adapter }) => adapter === "cli")).toEqual([])
  // The commented example is one that works.
  const withExample = parseModelCatalog(text.replace(/^  # (claude: \{.*\})$/m, "  $1"))
  expect([withExample.unusable, withExample.profiles.get("claude")]).toMatchObject([[], { adapter: "cli", installation: { home: "/var/lib/beliefloop/claude-code" } }])
})
