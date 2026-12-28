// Providers that an Admin adds in the settings, over HTTP on the composed application and PostgreSQL. SIMULATED: OpenRouter, a
// server of our own and the built-in vendor, all on localhost. No request leaves this machine.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, ModelPurpose } from "@beliefloop/contracts"
import { type ModelPrices, type ModelProviderCheck, type ModelSettings, type ModelUsageReport, type ProviderModels, SIMULATED_MEMBER_HEADER, type SystemStatus, WAITING_FOR_START } from "@beliefloop/contracts/http"
import { type Application, compose } from "../../src/composition"
import { ControlledClock } from "../clock"
import { as } from "../contract/examples"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { OPENROUTER_MODELS } from "../openrouter-models"
import { request } from "../unit/models/support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { LOCAL_EMBEDDING, type ModelDefaults } from "../../src/infrastructure/models"

setDefaultTimeout(60_000)

const PATH = "/api/settings/models"
const [ROUTER_KEY, OTHER_KEY] = ["sk-or-simulated-1", "sk-or-simulated-2"]

type Call = { path: string; key: string | null; body: any }
function startServer(answer: (call: Call) => Response) {
  const seen: Call[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(received) {
      const call = { path: `${received.method} ${new URL(received.url).pathname}`, key: received.headers.get("authorization"), body: received.method === "POST" ? await received.json() : null }
      seen.push(call)
      return answer(call)
    },
  })
  afterAll(() => server.stop(true))
  return { url: server.url.origin, seen, asked: () => seen.map(({ path }) => path), paid: () => seen.filter(({ path }) => path.startsWith("POST")) }
}
const answered = (model: string, usage: object = {}) => Response.json({ model, choices: [{ message: { role: "assistant", content: '{"answer":"yes"}' }, finish_reason: "stop" }], usage: { prompt_tokens: 1_000, completion_tokens: 100, total_tokens: 1_100, ...usage } })

let models = OPENROUTER_MODELS
let failure: number | null = null
// The name in its answers. Null: the one it was asked for.
let answersAs: string | null = null
const openRouter = startServer(({ path, key, body }) => {
  if (failure) return Response.json({ error: { code: failure, message: "kestrel says no" } }, { status: failure })
  if (key !== `Bearer ${ROUTER_KEY}` && key !== `Bearer ${OTHER_KEY}`) return Response.json({ error: { code: 401, message: "No auth credentials found" } }, { status: 401 })
  if (path === "GET /api/v1/key") return Response.json({ data: { label: "sk-or-…", usage: 1, limit: null, limit_remaining: null, is_free_tier: false } })
  // Each account sees what its own settings allow.
  if (path === "GET /api/v1/models/user") return Response.json({ data: key === `Bearer ${ROUTER_KEY}` ? models : models.slice(0, 1) })
  if (path === "POST /api/v1/chat/completions") return answered(answersAs ?? body.model, { cost: 0.00021, prompt_tokens_details: { cached_tokens: 0 } })
  return new Response(null, { status: 404 })
})
const local = startServer(({ path, body }) => (path === "GET /v1/models" ? Response.json({ object: "list", data: [{ id: "qwen3:8b" }] }) : answered(body.model)))
const builtIn = startServer(({ body }) => answered(body.model))
const SERVERS = [openRouter, local, builtIn]
const [ROUTER_URL, LOCAL_URL] = [`${openRouter.url}/api/v1`, `${local.url}/v1`]

const MODELS: ModelDefaults = {
  profiles: { standard: { adapter: "deepseek", model: "deepseek-flash", baseUrl: builtIn.url, keyEnv: "PROVIDERS_TEST_KEY" } },
  generation: "standard",
  embedding: LOCAL_EMBEDDING,
}
const REMOTE_EMBEDDING: ModelDefaults = { ...MODELS, embedding: { adapter: "openai-compatible", provider: "vectors", model: "vectors-1", dimensions: 384, baseUrl: LOCAL_URL, keyEnv: "PROVIDERS_TEST_VECTORS" } }

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Application[] = []
let told: string[] = []
const clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
beforeEach(async () => {
  for (const { seen } of SERVERS) seen.length = 0
  ;[models, failure, answersAs, open, told] = [OPENROUTER_MODELS, null, null, [], []]
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(app => app.close()))
  await database.drop()
})

async function start(modelDefaults = MODELS, modelEndpoints = [ROUTER_URL, LOCAL_URL]) {
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: "simulated-settings-key-of-32-characters", modelEndpoints, host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: (...entry) => void told.push(JSON.stringify(entry)), clock, github: new FakeGitHub([]), encoder: encoderA(), modelDefaults, backgroundWork: "full" },
  )
  open.push(app)
  async function send(method: string, path: string, body?: object) {
    const response = await app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: "alex", "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
    const text = await response.text()
    told.push(text)
    return { status: response.status, body: JSON.parse(text) as any }
  }
  async function ok<T>(method: string, path: string, body?: object): Promise<T> {
    const answer = await send(method, path, body)
    if (answer.status !== 200) throw new Error(`${path}: ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body as T
  }
  return {
    app,
    send,
    read: () => ok<ModelSettings>("GET", PATH),
    update: (expectedVersion: number, body: object) => ok<ModelSettings>("PATCH", PATH, { expectedVersion, ...body }),
    list: (provider = "openrouter", query = "") => ok<ProviderModels>("GET", `${PATH}/providers/${provider}/models${query}`),
    check: (provider = "openrouter", body: object = {}) => ok<ModelProviderCheck>("POST", `${PATH}/providers/${provider}/test`, body),
    prices: () => ok<ModelPrices>("GET", `${PATH}/prices`),
    usage: () => ok<ModelUsageReport>("GET", `${PATH}/usage`),
    status: () => ok<SystemStatus>("GET", "/api/status"),
    resume: () => ok("POST", "/api/runtime/paid-calls/resume", {}),
    ask(role: ActorKind = ActorKind.Dream) {
      const trace = new SimulatedTrace()
      const context = simulatedExecution({ taskId: "task-1", trace, ...as(role) })
      return app.models.generation(role).generate({ ...request, purpose: ModelPurpose.Judgment }, context).then(answer => ({ answer, ended: trace.eventsOf(context.runId).find(({ name }) => name === "call.ended")!.data as any }))
    },
  }
}
const key = (value = ROUTER_KEY) => ({ openrouter: { action: "replace", value } })
const ADDED = { providers: { openrouter: { adapter: "openrouter", baseUrl: ROUTER_URL } }, credentials: key() }
const profile = (model: string) => ({ main: { provider: "openrouter", model } })

describe("OpenRouter from nothing", () => {
  test("is added, tested, browsed and made the default in the settings alone, and nothing is paid before somebody starts it", async () => {
    const process = await start()
    const kinds = (await process.read()).providerKinds
    expect(kinds.map(({ adapter }) => adapter)).toEqual(["deepseek", "openrouter", "openai", "qwen", "self-hosted", "openai-compatible"])
    expect(kinds.find(({ adapter }) => adapter === "openrouter")).toMatchObject({ defaultBaseUrl: "https://openrouter.ai/api/v1", needsKey: true, listsModels: true })

    const added = await process.update(0, ADDED)
    expect(added.providers.find(({ name }) => name === "openrouter")).toMatchObject({ label: "OpenRouter", origin: "added", baseUrl: ROUTER_URL, credential: { isSet: true } })
    expect(openRouter.seen).toEqual([])
    expect(await process.check()).toMatchObject({ outcome: "listed", isKeyValid: true })
    const { models: listed, isForAccount } = await process.list()
    expect(isForAccount).toBe(true)
    // The one that draws is left out, because it writes no text alone.
    expect(listed.map(({ id }) => id)).toEqual(["qwen/qwen3.5-flash", "openai/gpt-6-luna", "example/open-small:free", "openrouter/auto"])
    expect(listed[0]).toMatchObject({ name: "Qwen: Qwen3.5 Flash", contextLength: 1_000_000, tools: true, structuredOutput: "schema", price: { inputUsdPerMillion: 0.1, cachedInputUsdPerMillion: null, outputUsdPerMillion: 0.4 }, unsuitableFor: [] })

    const chosen = await process.update(added.version, { profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
    expect(chosen.roles.map(({ role, model, problem, notices }) => [role, model, problem, notices])).toEqual(["provider", "investigator", "skeptic", "dream", "assistant"].map(role => [role, "qwen/qwen3.5-flash", null, []]))
    expect(chosen.profiles.find(({ name }) => name === "main")).toMatchObject({ origin: "added", maxRequestBytes: 1_048_576, limits: { contextLength: 1_000_000, maxOutputTokens: 65_536 }, listedAt: "2026-12-20T09:00:00.000Z" })
    // Everything so far was free.
    expect(SERVERS.flatMap(server => server.paid())).toEqual([])
    expect(new Set(openRouter.asked())).toEqual(new Set(["GET /api/v1/key", "GET /api/v1/models/user"]))
    expect((await process.status()).model.reason).toBe("paused")
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })

    await process.resume()
    expect((await process.ask()).ended.model).toMatchObject({ model: "openrouter/qwen/qwen3.5-flash", reportedCost: 0.00021, estimatedCost: 0.00014 })
    expect(openRouter.paid()[0]).toMatchObject({ key: `Bearer ${ROUTER_KEY}`, body: { model: "qwen/qwen3.5-flash", provider: { require_parameters: true } } })
    expect(told.join()).not.toContain(ROUTER_KEY)
  })

  test("outlasts a restart, needs no list for that, and is recorded and priced like any other", async () => {
    const first = await start()
    await first.update(0, { ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
    await first.resume()
    openRouter.seen.length = 0
    const later = await start()
    expect((await later.ask()).answer).toMatchObject({ output: { answer: "yes" } })
    expect(openRouter.asked()).toEqual(["POST /api/v1/chat/completions"])
    expect(await later.prices()).toMatchObject({ prices: [], reported: [{ model: "openrouter/qwen/qwen3.5-flash", inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.4, readAt: "2026-12-20T09:00:00.000Z" }] })
    // What an Admin enters comes first.
    const { version } = await later.read()
    await later.app.api.request(`${PATH}/prices`, { method: "PATCH", headers: { [SIMULATED_MEMBER_HEADER]: "alex", "Content-Type": "application/json" }, body: JSON.stringify({ expectedVersion: version, prices: { "openrouter/qwen/qwen3.5-flash": { inputUsdPerMillion: 1, cachedInputUsdPerMillion: null, outputUsdPerMillion: 1 } } }) })
    expect((await later.ask()).ended.model.estimatedCost).toBe(0.0011)
  })
})

describe("the list of models", () => {
  test("is read again after a while, on demand, for another key and never from the public one", async () => {
    const process = await start()
    await process.update(0, ADDED)
    const lists = () => openRouter.seen.filter(({ path }) => path === "GET /api/v1/models/user").length
    await process.list()
    await process.list()
    expect(lists()).toBe(1)
    await process.list("openrouter", "?refresh=true")
    expect(lists()).toBe(2)
    await clock.advance(5 * 60_000 + 1)
    await process.list()
    expect(lists()).toBe(3)
    // Another account does not see the list of the first one.
    const { version } = await process.read()
    await process.update(version, { credentials: key(OTHER_KEY) })
    expect((await process.list()).models).toHaveLength(1)
    failure = 403
    expect(await process.list("openrouter", "?refresh=true")).toMatchObject({ outcome: "refused", isKeyValid: false, models: [] })
    expect(openRouter.asked()).not.toContain("GET /api/v1/models")
  })

  test("may fail or lose the chosen model, and everything that is configured stays and works", async () => {
    const process = await start()
    const before = await process.update(0, { ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
    await process.resume()
    for (const [status, outcome] of [[500, "unavailable"], [429, "rate_limited"], [402, "no_credit"]] as const) {
      failure = status
      expect(await process.list("openrouter", "?refresh=true")).toMatchObject({ outcome, models: [] })
      expect(await process.check()).toMatchObject({ outcome, httpStatus: status, profiles: [{ model: "qwen/qwen3.5-flash", isListed: null }] })
    }
    failure = null
    models = OPENROUTER_MODELS.slice(1)
    expect(await process.check()).toMatchObject({ outcome: "listed", profiles: [{ name: "main", model: "qwen/qwen3.5-flash", isListed: false }] })
    expect((await process.read()).roles).toEqual(before.roles)
    await process.ask()
    // No other model takes its place.
    expect(openRouter.paid().map(({ body }) => [body.model, body.models])).toEqual([["qwen/qwen3.5-flash", undefined]])
  })

  test("does not have to know a model, and a provider that is down does not keep it from being chosen", async () => {
    const process = await start()
    failure = 500
    const chosen = await process.update(0, { ...ADDED, profiles: profile("brand/new-model"), roles: { dream: "main" } })
    expect(chosen.roles.find(({ role }) => role === "dream")).toMatchObject({ model: "brand/new-model", problem: null, notices: ["output_unknown", "price_unknown"] })
    expect(chosen.profiles.find(({ name }) => name === "main")).toMatchObject({ listedAt: null, limits: { contextLength: null, maxOutputTokens: 32_768 } })
    failure = null
    await process.resume()
    expect((await process.ask()).ended.model).not.toHaveProperty("estimatedCost")
    expect(openRouter.paid()[0]!.body.max_tokens).toBe(request.maxOutputTokens)
  })
})

describe("what cannot work is refused before it is stored", () => {
  test("a model without tools for a role that needs them, and one that draws", async () => {
    const process = await start()
    const { version } = await process.update(0, ADDED)
    const refused = (body: object) => process.send("PATCH", PATH, { expectedVersion: version, ...body })
    expect(await refused({ profiles: profile("example/open-small:free"), generation: "main" })).toMatchObject({ status: 400, body: { error: { code: "invalid_input", message: expect.stringContaining("cannot use tools") } } })
    expect((await refused({ profiles: profile("example/painter") })).status).toBe(400)
    // Dream reads and writes without tools. The price is known to be zero, which is not the same as unknown. A long source
    // would not fit into its context.
    const changed = await process.update(version, { profiles: profile("example/open-small:free"), roles: { dream: "main" } })
    expect(changed.roles.find(({ role }) => role === "dream")).toMatchObject({ problem: null, notices: ["small_context"] })
    await process.resume()
    expect((await process.ask()).ended.model.estimatedCost).toBe(0)
  })

  test("a provider without a kind, an address or an approval, and the change of its address without its key", async () => {
    const process = await start()
    const refused = async (version: number, body: object) => expect([body, (await process.send("PATCH", PATH, { expectedVersion: version, ...body })).status]).toEqual([body, 400])
    await refused(0, { providers: { mine: {} } })
    await refused(0, { providers: { mine: { adapter: "nobody" } } })
    await refused(0, { providers: { mine: { adapter: "openai-compatible" } } })
    await refused(0, { providers: { mine: { adapter: "openai-compatible", baseUrl: "https://models.example.com/v1" } } })
    // The address of a vendor is only official for the kind of that vendor.
    await refused(0, { providers: { mine: { adapter: "openai-compatible", baseUrl: "https://api.openai.com/v1" } } })
    await refused(0, { providers: { "Not A Name": { adapter: "openrouter" } } })
    await refused(0, { providers: { deepseek: { adapter: "openrouter" } } })
    await refused(0, { providers: { deepseek: null } })
    const { version } = await process.update(0, ADDED)
    await refused(version, { providers: { openrouter: { baseUrl: LOCAL_URL } } })
    expect(SERVERS.flatMap(({ seen }) => seen)).toEqual([])
  })
})

test("a server of our own works without a key, and no key of another provider reaches it", async () => {
  const process = await start()
  const changed = await process.update(0, { ...ADDED, providers: { ...ADDED.providers, local: { adapter: "self-hosted", label: "The box in the office", baseUrl: LOCAL_URL } }, profiles: { small: { provider: "local", model: "qwen3:8b", limits: { contextLength: 32_768, maxOutputTokens: 4_096, tools: true, structuredOutput: null } } }, roles: { dream: "small" } })
  expect(changed.providers.find(({ name }) => name === "local")).toMatchObject({ label: "The box in the office", needsKey: false, credential: { isSet: false } })
  expect(changed.roles.find(({ role }) => role === "dream")).toMatchObject({ problem: null, notices: ["output_unknown", "small_context", "price_unknown"] })
  expect(await process.check("local")).toMatchObject({ key: "none", outcome: "listed", isKeyValid: null, profiles: [{ isListed: true }] })
  await process.resume()
  await process.ask()
  expect(local.seen.every(({ key }) => key === null)).toBe(true)
  expect(local.paid()).toHaveLength(1)
  // OpenRouter is there and was never needed.
  expect(openRouter.seen).toEqual([])
})

test("no key goes to an address that the operator has withdrawn, also not to ask about another model", async () => {
  const before = await start()
  const { version } = await before.update(0, { ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
  await before.app.close()
  open.pop()
  openRouter.seen.length = 0
  const after = await start(MODELS, [])
  const patch = { profiles: { main: { model: "qwen/another" } } }
  const trial = await after.update(version, { ...patch, validateOnly: true })
  expect(trial.roles.find(({ role }) => role === "dream")).toMatchObject({ model: "qwen/another", problem: "address_not_approved" })
  await after.update(version, patch)
  expect(openRouter.seen).toEqual([])
})

test("a provider goes with its key and its prices, not while a profile uses it, and the others go on", async () => {
  const process = await start()
  const before = await process.update(0, { ...ADDED, credentials: { ...key(), deepseek: { action: "replace", value: "sk-simulated-built-in" } }, profiles: profile("qwen/qwen3.5-flash"), roles: { dream: "main" } })
  await process.resume()
  expect(await process.send("PATCH", PATH, { expectedVersion: before.version, providers: { openrouter: null } })).toMatchObject({ status: 400, body: { error: { message: expect.stringContaining('"main" still uses') } } })
  const after = await process.update(before.version, { providers: { openrouter: null }, profiles: { main: null }, roles: { dream: null } })
  expect(after.providers.map(({ name }) => name)).toEqual(["deepseek", "transformers.js"])
  expect((await process.app.modelSettings.current()).credentialOf("openrouter")).toBeNull()
  await process.ask()
  expect([builtIn.paid().length, openRouter.paid().length]).toEqual([1, 0])
  // Under the same name it begins without a key.
  const again = await process.update(after.version, { providers: ADDED.providers })
  expect(again.providers.find(({ name }) => name === "openrouter")).toMatchObject({ credential: { isSet: false } })
  expect(await process.list()).toMatchObject({ outcome: "key_missing", readAt: null, models: [] })
})

describe("the first usable model", () => {
  test("does not pause anything if the change fails, and a later change of the model neither pauses nor starts", async () => {
    const process = await start()
    expect((await process.send("PATCH", PATH, { expectedVersion: 0, ...ADDED, profiles: profile("m"), generation: "nothing" })).status).toBe(400)
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: false })
    // A trial stores nothing and pauses nothing.
    expect((await process.send("PATCH", PATH, { expectedVersion: 0, validateOnly: true, ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })).status).toBe(200)
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: false })

    const { version } = await process.update(0, { ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
    await process.resume()
    const next = await process.update(version, { profiles: profile("openai/gpt-6-luna") })
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: false })
    await process.send("POST", "/api/runtime/paid-calls/pause", { reason: "The bill" })
    await process.update(next.version, { profiles: profile("qwen/qwen3.5-flash") })
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: true, reason: "The bill" })
    await expect(process.ask()).rejects.toMatchObject({ code: "paused" })
  })

  test("stays paused when two Admins store it at once and one of them comes too late", async () => {
    const process = await start()
    const change = { expectedVersion: 0, ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" }
    const answers = await Promise.all([1, 2, 3].map(() => process.send("PATCH", PATH, change)))
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409, 409])
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })
    await expect(process.ask()).rejects.toMatchObject({ code: "paused" })
  })

  test("also waits when a reset makes it usable", async () => {
    const process = await start()
    // The default names a provider without a key, so the key of the other one makes nothing usable yet.
    const { version } = await process.update(0, { providers: ADDED.providers, profiles: profile("qwen/qwen3.5-flash"), generation: "main", credentials: { deepseek: { action: "replace", value: "sk-simulated" } } })
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: false })
    await process.send("POST", `${PATH}/reset`, { expectedVersion: version, validateOnly: true })
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: false })
    expect((await process.send("POST", `${PATH}/reset`, { expectedVersion: version })).body.roles.every(({ problem }: { problem: unknown }) => problem === null)).toBe(true)
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })
  })

  test("the key of a remote embedding waits too, because it would fill the index", async () => {
    const process = await start(REMOTE_EMBEDDING)
    await process.send("PUT", `${PATH}/providers/vectors/credential`, { expectedVersion: 0, credential: { action: "replace", value: "sk-simulated" } })
    expect(await process.app.paidCalls.state()).toMatchObject({ isPaused: true, reason: WAITING_FOR_START })
  })
})

test("a model that is chosen again while its provider is down keeps what was known about it", async () => {
  const process = await start()
  const { version, profiles } = await process.update(0, { ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
  const known = profiles.find(({ name }) => name === "main")!
  expect(known.limits.contextLength).toBe(1_000_000)
  failure = 503
  // Another process has no list in its memory.
  const later = await start()
  const changed = await later.update(version, { profiles: profile("qwen/qwen3.5-flash"), roles: { dream: "main" } })
  expect(changed.profiles.find(({ name }) => name === "main")).toMatchObject({ limits: known.limits, maxRequestBytes: known.maxRequestBytes, listedAt: known.listedAt })
  // Nothing is known about another model.
  const other = await later.update(changed.version, { profiles: profile("openai/gpt-6-luna") })
  expect(other.profiles.find(({ name }) => name === "main")).toMatchObject({ limits: { contextLength: null }, listedAt: null })
})

test("adding a provider under a taken name replaces neither its key nor its address", async () => {
  const process = await start()
  const { version } = await process.update(0, ADDED)
  expect(await process.send("PATCH", PATH, { expectedVersion: version, ...ADDED, credentials: key(OTHER_KEY) })).toMatchObject({ status: 400, body: { error: { message: expect.stringContaining("already") } } })
  await process.check()
  expect(openRouter.seen[0]).toMatchObject({ key: `Bearer ${ROUTER_KEY}` })
})

test("one odd entry spoils neither the list nor the prices", async () => {
  const [first, second] = OPENROUTER_MODELS as any[]
  models = [
    { ...first, name: " " },
    { ...second, name: "Odd", pricing: { prompt: "2", completion: "1e999" }, expiration_date: "+020000-01-01T00:00:00Z", architecture: { input_modalities: ["text", ""], output_modalities: ["text"] } },
    { id: " " },
    { id: "x".repeat(500) },
  ] as typeof models
  const process = await start()
  await process.update(0, ADDED)
  const { models: found } = await process.list()
  expect(found.map(({ id }) => id)).toEqual([first.id, second.id])
  expect(found[0]!.name).toBeNull()
  expect(found[1]).toMatchObject({ price: null, endsOn: null, inputModalities: ["text"] })
  await process.update(1, { profiles: profile(second.id) })
  expect((await process.prices()).reported).toEqual([])
})

test("the price of an Admin comes before the one of the provider, also when the answer has a dated name", async () => {
  answersAs = "qwen/qwen3.5-flash-20260224"
  const process = await start()
  const { version } = await process.update(0, { ...ADDED, profiles: profile("qwen/qwen3.5-flash"), generation: "main" })
  await process.resume()
  expect((await process.ask()).ended.model).toMatchObject({ model: `openrouter/${answersAs}`, estimatedCost: 0.00014 })
  await process.send("PATCH", `${PATH}/prices`, { expectedVersion: version, prices: { "openrouter/qwen/qwen3.5-flash": { inputUsdPerMillion: 10, cachedInputUsdPerMillion: null, outputUsdPerMillion: 0 } } })
  expect((await process.ask()).ended.model.estimatedCost).toBe(0.01)
})
