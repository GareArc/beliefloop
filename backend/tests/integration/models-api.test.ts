// The model settings over HTTP on the composed application and PostgreSQL. SIMULATED: two vendors that answer on
// localhost and count what they are asked, the sign-in and GitHub. Each composed application stands for one process.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type ExecutionContext, ModelPurpose, type RunBudget, TraceEventName } from "@beliefloop/contracts"
import { type Capabilities, type ModelPrices, type ModelProviderCheck, type ModelSettings, type ModelUsageReport, SIMULATED_MEMBER_HEADER, type ProviderModels, type SystemStatus, WAITING_FOR_START } from "@beliefloop/contracts/http"
import { type Application, compose } from "../../src/composition"
import type { CompositionOptions } from "../../src/composition/options"
import { createProviderRegistry, LOCAL_EMBEDDING, type ModelDefaults, PROVIDERS } from "../../src/infrastructure/models"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { traceEvents } from "../../db/core/schema/trace"
import { dispatches } from "../../db/core/schema/dispatch"
import { settings, settingsChanges } from "../../db/core/schema/settings"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { type Clock, systemClock } from "../../src/shared/clock"
import { ControlledClock } from "../clock"
import { as, draft, prepared } from "../contract/examples"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { mockProvider } from "../mock-provider"
import { traceHarness } from "../trace-harness"
import { request } from "../unit/models/support"
import { historian } from "./evidence-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)

const SETTINGS_KEY = "simulated-settings-key-of-32-characters"
const [ENV_KEY, NEW_KEY, ACME_KEY] = ["sk-simulated-env", "sk-simulated-new", "sk-simulated-acme"]
const VENDOR_WORDS = "kestrel says no"
const PATH = "/api/settings/models"

// Knows some keys, and names what it was asked: the key and the model of each generation.
function startVendor(...keys: string[]) {
  const vendor = { keys, calls: [] as { key: string; model: string; maxTokens: number }[], lists: [] as string[], status: 200, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } as object | undefined, answersAs: null as string | null }
  const server = Bun.serve({
    port: 0,
    async fetch(received) {
      const key = (received.headers.get("authorization") ?? "").replace("Bearer ", "")
      if (received.method === "GET") vendor.lists.push(key)
      else {
        const { model, max_tokens } = (await received.json()) as { model: string; max_tokens: number }
        vendor.calls.push({ key, model, maxTokens: max_tokens })
      }
      if (vendor.status !== 200) return new Response(VENDOR_WORDS, { status: vendor.status, headers: { Location: "https://elsewhere.example.com/" } })
      if (!vendor.keys.includes(key)) return new Response(`${VENDOR_WORDS} ${key}`, { status: 401 })
      if (received.method === "GET") return Response.json({ object: "list", data: [{ id: "deepseek-flash" }, { id: "acme-medium" }] })
      const { model } = vendor.calls.at(-1)!
      return Response.json({ model: vendor.answersAs ?? model, choices: [{ message: { role: "assistant", content: '{"answer":"yes"}' }, finish_reason: "stop" }], usage: vendor.usage })
    },
  })
  afterAll(() => server.stop(true))
  return Object.assign(vendor, { url: server.url.href.replace(/\/$/, "/v1") })
}
const deepseek = startVendor(ENV_KEY, NEW_KEY)
const acme = startVendor(ACME_KEY)
// Runs at an address that nothing here comes with. Without an approval nothing may reach it.
const custom = startVendor(ENV_KEY, NEW_KEY)

const VARIABLES = ["MODELS_TEST_KEY", "MODELS_TEST_ACME_KEY"] as const
const MODELS: ModelDefaults = {
  profiles: {
    standard: { adapter: "deepseek", model: "deepseek-flash", baseUrl: deepseek.url, keyEnv: VARIABLES[0] },
    expert: { adapter: "openai-compatible", provider: "acme", model: "acme-medium", baseUrl: acme.url, keyEnv: VARIABLES[1] },
  },
  generation: "standard",
  embedding: LOCAL_EMBEDDING,
  concurrentCalls: 2,
}

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Application[] = []
let logged: unknown[] = []
let answers: string[] = []
beforeEach(async () => {
  deepseek.keys = [ENV_KEY, NEW_KEY]
  for (const vendor of [deepseek, acme, custom]) Object.assign(vendor, { calls: [], lists: [], status: 200, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, answersAs: null })
  process.env[VARIABLES[0]] = ENV_KEY
  delete process.env[VARIABLES[1]]
  ;[open, logged, answers] = [[], [], []]
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(app => app.close()))
  await database.drop()
  for (const name of VARIABLES) delete process.env[name]
})

const clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
async function start({ settingsKey = SETTINGS_KEY as string | null, clock: own = clock as Clock, modelEndpoints = undefined as string[] | undefined, own: options = {} as Partial<CompositionOptions> } = {}) {
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey, modelEndpoints, host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: (...entry) => void logged.push(entry), clock: own, github: new FakeGitHub([]), encoder: encoderA(), modelDefaults: MODELS, backgroundWork: "full", ...options },
  )
  open.push(app)
  async function send(method: string, path: string, body?: object, member = "alex") {
    const init = { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) }
    const response = await app.api.request(path, init)
    const text = await response.text()
    answers.push(text)
    return { status: response.status, body: JSON.parse(text) as any }
  }
  async function ok<T>(method: string, path: string, body?: object): Promise<T> {
    const answer = await send(method, path, body)
    if (answer.status !== 200) throw new Error(`${path}: ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body as T
  }
  const ask = (role: ActorKind = ActorKind.Skeptic, context: ExecutionContext = simulatedExecution({ taskId: "task-1", trace: new SimulatedTrace(), ...as(role) }), purpose?: ModelPurpose) =>
    app.models.generation(role).generate({ ...request, purpose }, context)
  return {
    app,
    send,
    ask,
    read: () => ok<ModelSettings>("GET", PATH),
    update: (body: object) => ok<ModelSettings>("PATCH", PATH, body),
    credential: (provider: string, body: object) => ok<ModelSettings>("PUT", `${PATH}/providers/${provider}/credential`, body),
    check: (provider: string, body: object = {}) => ok<ModelProviderCheck>("POST", `${PATH}/providers/${provider}/test`, body),
    list: (provider: string, query = "") => ok<ProviderModels>("GET", `${PATH}/providers/${provider}/models${query}`),
    reset: (body: object) => ok<ModelSettings>("POST", `${PATH}/reset`, body),
    prices: () => ok<ModelPrices>("GET", `${PATH}/prices`),
    setPrices: (expectedVersion: number, prices: object) => ok<ModelPrices>("PATCH", `${PATH}/prices`, { expectedVersion, prices }),
    usage: (query = "") => ok<ModelUsageReport>("GET", `${PATH}/usage${query}`),
    status: () => ok<SystemStatus>("GET", "/api/status"),
    investigation: async () => ({
      ...(await ok<SystemStatus>("GET", "/api/status")).investigation,
      feature: (await ok<Capabilities>("GET", "/api/capabilities")).features.find(({ id }) => id === "investigation")!,
      component: (await ok<{ components: { kind: string; reason: string }[] }>("GET", "/api/runtime")).components.find(({ kind }) => kind === "investigation")!,
    }),
  }
}
const replace = (value: string) => ({ action: "replace", value })
const clear = { action: "clear" }
const roleIn = (view: ModelSettings, role: string) => view.roles.find(found => found.role === role)!
const providerIn = (view: ModelSettings, name: string) => view.providers.find(found => found.name === name)!

// A run that PostgreSQL records, as the runtime starts it.
async function startRun(role: ActorKind, taskId: string, budget: Partial<RunBudget> = {}, causes?: ExecutionContext["causes"]) {
  const traces = openDatabase(database.url)
  const { recorder } = traceHarness(createPostgresTraceStore(traces), async () => {})
  const context = simulatedExecution({ taskId, ...as(role), trace: { recorder }, budget, ...(causes && { causes }) })
  await context.trace.record({ name: TraceEventName.RunStarted, data: { invocation: { taskId, causes: context.causes, actor: context.actor, budget: context.budget } } })
  return { context, close: () => traces.close() }
}

describe("a change of the models", () => {
  test("a new key, profile and role are used by the next call of every process, and outlast a restart", async () => {
    const [one, other] = [await start(), await start()]
    for (const process of [one, other]) await process.ask()
    expect(deepseek.calls.map(({ key }) => key)).toEqual([ENV_KEY, ENV_KEY])
    expect(await one.read()).toMatchObject({ version: 1, origin: "environment", canChange: true, generation: { profile: "standard" } })

    const changed = await one.update({
      expectedVersion: 1,
      roles: { skeptic: "expert" },
      profiles: { standard: { model: "deepseek-large" } },
      credentials: { deepseek: replace(NEW_KEY), acme: replace(ACME_KEY) },
    })
    expect(changed).toMatchObject({ version: 2, origin: "stored", updatedBy: "alex" })
    expect(roleIn(changed, "skeptic")).toEqual({ role: "skeptic", profile: "expert", source: "assigned", provider: "acme", model: "acme-medium", problem: null, notices: ["tools_unknown", "output_unknown", "price_unknown"] })
    for (const process of [one, other, await start()]) {
      deepseek.calls = []
      acme.calls = []
      await process.ask(ActorKind.Skeptic)
      await process.ask(ActorKind.Investigator)
      expect([acme.calls, deepseek.calls]).toMatchObject([[{ key: ACME_KEY, model: "acme-medium" }], [{ key: NEW_KEY, model: "deepseek-large" }]])
      expect((await process.read()).version).toBe(2)
    }
  })

  test("a run that goes on uses the change from its next call, and its limits count all calls", async () => {
    const process = await start()
    const { context, close } = await startRun(ActorKind.Skeptic, "limits", { maxModelCalls: 3 })
    await process.ask(ActorKind.Skeptic, context)
    await process.update({ expectedVersion: 1, roles: { skeptic: "expert" }, credentials: { acme: replace(ACME_KEY) } })
    await process.ask(ActorKind.Skeptic, context)
    const { modelCalls, tokens } = context.allowance.remaining()
    expect([modelCalls, tokens]).toEqual([1, context.budget.maxTokens - 240])
    await process.update({ expectedVersion: 2, roles: { skeptic: null } })
    await process.ask(ActorKind.Skeptic, context)
    await expect(process.ask(ActorKind.Skeptic, context)).rejects.toMatchObject({ code: "budget_exhausted" })
    expect([deepseek.calls.length, acme.calls.length]).toEqual([2, 1])
    expect([...deepseek.calls, ...acme.calls].map(({ maxTokens }) => maxTokens)).toEqual([100, 100, 100])

    const started = (await openedEvents()).filter(({ name }) => name === TraceEventName.CallStarted).map(({ data }) => (data as any).model)
    expect(started).toMatchObject([
      { model: "deepseek/deepseek-flash", profile: "standard" },
      { model: "acme/acme-medium", profile: "expert" },
      { model: "deepseek/deepseek-flash", profile: "standard" },
    ])
    await close()
  })

  test("a provider that the composition root registers is chosen, called, tested and recorded like any other", async () => {
    const mock = mockProvider({ capabilities: { tools: true } })
    const own = {
      modelProviders: createProviderRegistry([...PROVIDERS.values(), mock.provider]),
      modelDefaults: { ...MODELS, profiles: { ...MODELS.profiles, studio: { adapter: "mock", provider: "studio", model: "mock-1", keyEnv: VARIABLES[1] } } },
    }
    const first = await start({ own })
    const changed = await first.update({ expectedVersion: 1, generation: "studio", credentials: { studio: replace("sk-mock") } })
    expect(providerIn(changed, "studio")).toMatchObject({ adapter: "mock", credential: { isSet: true } })
    expect(roleIn(changed, "dream")).toMatchObject({ source: "default", provider: "studio", model: "mock-1", problem: null })
    // It offers no list, so nothing was asked and nothing is claimed.
    expect(await first.check("studio")).toMatchObject({ outcome: "no_list", httpStatus: null })
    for (const process of [first, await start({ own })]) expect(await process.ask(ActorKind.Dream)).toMatchObject({ output: { answer: "yes" } })
    expect(mock.calls).toEqual(Array(2).fill({ provider: "studio", baseUrl: "https://mock.example.com", apiKey: "sk-mock", model: "mock-1" }))
    expect(deepseek.calls).toEqual([])
    expect(answers.join()).not.toContain("sk-mock")
  })

  test("a stale version conflicts, and of two Admins one wins", async () => {
    const [one, other] = [await start(), await start()]
    const answered = await Promise.all([one, other].map((process, index) => process.send("PATCH", PATH, { expectedVersion: 1, concurrentCalls: index + 5 })))
    expect(answered.map(({ status }) => status).toSorted()).toEqual([200, 409])
    // It names a profile that is not there, but the version is what the person has to know first.
    expect(await one.send("PATCH", PATH, { expectedVersion: 1, roles: { dream: "nothing" } })).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
    expect((await one.send("POST", `${PATH}/reset`, { expectedVersion: 1 })).status).toBe(409)
    expect((await one.send("PUT", `${PATH}/providers/acme/credential`, { expectedVersion: 1, credential: clear })).status).toBe(409)
    expect((await one.read()).version).toBe(2)
  })

  test("an invalid change is refused as a whole, and the working settings go on", async () => {
    const process = await start()
    const invalid: [string, object][] = [
      ["an unknown profile", { roles: { dream: "nothing" }, credentials: { deepseek: replace(NEW_KEY) } }],
      ["an unknown default", { generation: "nothing" }],
      ["a removed profile that a role uses", { profiles: { extra: null }, roles: { dream: "extra" } }],
      ["another provider for a built-in profile", { profiles: { standard: { provider: "acme" } } }],
      ["an unknown provider", { profiles: { extra: { provider: "nobody", model: "m" } } }],
      ["a new profile without a model", { profiles: { extra: { provider: "acme" } } }],
      ["a key for an unknown provider", { credentials: { nobody: replace(NEW_KEY) } }],
      ["an address without TLS", { providers: { acme: { baseUrl: "http://models.example.com/v1" } } }],
      ["an address with credentials", { providers: { acme: { baseUrl: "https://a:b@models.example.com/v1" } } }],
      ["a stored key for another host", { providers: { deepseek: { baseUrl: acme.url } } }],
    ]
    for (const [name, change] of invalid) {
      const { status, body } = await process.send("PATCH", PATH, { expectedVersion: 1, ...change })
      expect([name, status, body.error?.code]).toEqual([name, 400, "invalid_input"])
    }
    expect((await process.read()).version).toBe(1)
    await process.ask()
    expect(deepseek.calls).toMatchObject([{ key: ENV_KEY, model: "deepseek-flash" }])
  })

  test("a change that names a version which nobody has read is a conflict, also if that version comes meanwhile", async () => {
    const process = await start()
    const { modelSettings } = process.app
    const request = { actor: { kind: "member", memberId: "alex" }, validateOnly: false } as const
    // It is checked against the settings that it follows on, or it would send a key of the later ones to another address.
    const early = modelSettings.update({ ...request, expectedVersion: 2 }, { providers: { acme: { baseUrl: deepseek.url } } })
    const other = modelSettings.update({ ...request, expectedVersion: 1 }, { concurrentCalls: 3, credentials: { acme: { action: "replace", value: ACME_KEY } } })
    expect(await early).toBeNull()
    expect((await other)?.current).toMatchObject({ version: 2, values: { concurrentCalls: 3 } })
  })

  test("a check stores nothing and shows what would apply", async () => {
    const process = await start()
    const checked = await process.update({ expectedVersion: 1, validateOnly: true, roles: { skeptic: "expert" } })
    expect(roleIn(checked, "skeptic")).toMatchObject({ profile: "expert", problem: "key_missing" })
    expect(await process.send("PATCH", PATH, { expectedVersion: 1, validateOnly: true, generation: "nothing" })).toMatchObject({ status: 400 })
    expect(await process.send("PATCH", PATH, { expectedVersion: 0, validateOnly: true, generation: null })).toMatchObject({ status: 409 })
    expect(await process.read()).toMatchObject({ version: 1, origin: "environment" })
  })

  test("a stored key goes to another address only with a confirmation, and a reset does the same", async () => {
    const process = await start()
    const moved = await process.update({ expectedVersion: 1, providers: { deepseek: { baseUrl: acme.url, keepKey: true } } })
    expect(providerIn(moved, "deepseek")).toMatchObject({ baseUrl: acme.url, builtInBaseUrl: deepseek.url, credential: { isSet: true } })
    await expect(process.ask()).rejects.toMatchObject({ code: "misconfigured" })
    expect(acme.calls).toMatchObject([{ key: ENV_KEY }])
    expect((await process.send("POST", `${PATH}/reset`, { expectedVersion: 2 })).status).toBe(400)
    const reset = await process.reset({ expectedVersion: 2, keepKeys: true })
    expect(providerIn(reset, "deepseek")).toMatchObject({ baseUrl: deepseek.url, credential: { isSet: true } })
    await process.ask()
    expect(deepseek.calls).toMatchObject([{ key: ENV_KEY }])
  })

  test("a profile can be added, assigned and removed, and a reset keeps the keys", async () => {
    const process = await start()
    const added = await process.update({ expectedVersion: 1, profiles: { "second-opinion": { provider: "acme", model: "acme-large" } }, roles: { skeptic: "second-opinion" }, credentials: { acme: replace(ACME_KEY) } })
    expect(added.profiles.find(({ name }) => name === "second-opinion")).toMatchObject({ origin: "added", builtIn: null, usedBy: ["skeptic"] })
    await process.ask()
    expect(acme.calls).toMatchObject([{ key: ACME_KEY, model: "acme-large" }])
    expect((await process.send("PATCH", PATH, { expectedVersion: 2, profiles: { "second-opinion": null } })).status).toBe(400)
    const reset = await process.reset({ expectedVersion: 2 })
    expect(reset.profiles.map(({ name }) => name)).toEqual(["standard", "expert"])
    expect(reset.providers.map(({ name, credential }) => [name, credential.isSet])).toEqual([["deepseek", true], ["acme", true], ["transformers.js", false]])
    expect(roleIn(reset, "skeptic")).toMatchObject({ profile: "standard", source: "default" })
  })

  test("a smaller request limit applies to the next call", async () => {
    const process = await start()
    await process.update({ expectedVersion: 1, profiles: { standard: { maxRequestBytes: 1_024 } } })
    const { context, close } = await startRun(ActorKind.Skeptic, "large")
    const large = process.app.models.generation(ActorKind.Skeptic).generate({ ...request, messages: [{ role: "user", content: "x".repeat(2_000) }] }, context)
    await expect(large).rejects.toMatchObject({ code: "invalid_input" })
    expect(deepseek.calls).toEqual([])
    await close()
  })
})

describe("the keys", () => {
  test("a cleared key stops the calls and never comes back from the environment", async () => {
    const process = await start()
    const cleared = await process.credential("deepseek", { expectedVersion: 1, credential: clear })
    expect(providerIn(cleared, "deepseek").credential).toEqual({ isSet: false, isReadable: true })
    expect(roleIn(cleared, "skeptic").problem).toBe("key_missing")
    for (const reader of [process, await start()]) {
      await expect(reader.ask()).rejects.toMatchObject({ code: "misconfigured" })
      const status = await reader.status()
      expect(status.model).toMatchObject({ reason: "model_key_missing", providersWithoutKey: ["deepseek"], action: { code: "store_model_key", by: "admin", operation: "setModelCredential" } })
      // The variable has a value that does not count, so naming it would mislead.
      expect(JSON.stringify(status)).not.toContain(VARIABLES[0])
    }
    expect(deepseek.calls).toEqual([])
    // The restarted process says which variable has a value that no longer counts.
    expect(logged).toContainEqual(["environment_ignored", expect.objectContaining({ variables: [VARIABLES[0]] })])
    expect(JSON.stringify(logged)).not.toContain(ENV_KEY)
  })

  test("a key that is added makes work possible without a restart, and the status says so", async () => {
    delete process.env[VARIABLES[0]]
    const started = await start()
    expect((await started.status()).model).toMatchObject({ isConfigured: false, providersWithoutKey: ["deepseek"] })
    await expect(started.ask()).rejects.toMatchObject({ code: "misconfigured", message: 'No key is stored for the provider "deepseek"' })
    await started.credential("deepseek", { expectedVersion: 0, credential: replace(NEW_KEY) })
    expect((await started.status()).model).toMatchObject({ isConfigured: true, providersWithoutKey: [], reason: "paused" })
    // The key alone spends nothing. An Admin starts the work, which may have been waiting for long.
    await expect(started.ask()).rejects.toMatchObject({ code: "paused" })
    expect(await started.app.paidCalls.state()).toMatchObject({ isPaused: true, changedBy: "alex", reason: WAITING_FOR_START })
    expect((await started.send("POST", "/api/runtime/paid-calls/resume", {})).status).toBe(200)
    expect((await started.status()).model).toMatchObject({ isConfigured: true, reason: "never_called" })
    await started.ask()
    expect(deepseek.calls).toMatchObject([{ key: NEW_KEY }])
  })

  test("a refusal from before a change says nothing about the present models", async () => {
    // The trace takes the time of the machine, and the settings take the time of this clock.
    const own = new ControlledClock(Date.now() - 60_000)
    const started = await start({ clock: own })
    deepseek.keys = [NEW_KEY]
    const { context, close } = await startRun(ActorKind.Skeptic, "refused")
    await expect(started.ask(ActorKind.Skeptic, context)).rejects.toMatchObject({ code: "misconfigured" })
    expect((await started.status()).model).toMatchObject({ reason: "model_rejected", action: { code: "change_model_settings", operation: "updateModelSettings" } })
    await own.advance(120_000)
    await started.credential("deepseek", { expectedVersion: 1, credential: replace(NEW_KEY) })
    expect((await started.status()).model).toMatchObject({ reason: "not_called_since_change", action: null })
    await started.ask(ActorKind.Skeptic, context)
    expect((await started.status()).model.reason).toBe("last_call_succeeded")
    await close()
  })

  test("without an encryption key the environment applies, and nothing can be changed", async () => {
    const process = await start({ settingsKey: null })
    expect(await process.read()).toMatchObject({ version: 0, canChange: false })
    await process.ask()
    expect(deepseek.calls).toMatchObject([{ key: ENV_KEY }])
    expect(await process.send("PATCH", PATH, { expectedVersion: 0, concurrentCalls: 3 })).toMatchObject({ status: 503, body: { error: { code: "unavailable" } } })
    expect(await process.send("PUT", `${PATH}/providers/deepseek/credential`, { expectedVersion: 0, credential: clear })).toMatchObject({ status: 503 })
  })

  test("no key reaches an answer, a log, the trace or the text of the database", async () => {
    const process = await start()
    const { context, close } = await startRun(ActorKind.Skeptic, "secrets")
    await process.update({ expectedVersion: 1, credentials: { deepseek: replace(NEW_KEY), acme: replace(ACME_KEY) } })
    await process.ask(ActorKind.Skeptic, context)
    await process.credential("deepseek", { expectedVersion: 2, credential: replace("sk-simulated-wrong") })
    await expect(process.ask(ActorKind.Skeptic, context)).rejects.toMatchObject({ code: "misconfigured" })
    await process.check("deepseek")
    await process.check("deepseek", { key: "sk-simulated-proposed" })
    await process.send("PATCH", PATH, { expectedVersion: 3, credentials: { nobody: replace("sk-simulated-lost") } })
    await process.send("GET", "/api/settings")
    await process.send("GET", "/api/settings/changes")
    const traces = openDatabase(database.url)
    const rows = [await traces.db.select().from(settings), await traces.db.select().from(settingsChanges), await traces.db.select().from(traceEvents)]
    await traces.close()
    const everything = JSON.stringify([rows, logged, answers])
    expect(everything).toContain("deepseek")
    expect(everything).not.toContain("sk-simulated")
    expect(everything).not.toContain(VENDOR_WORDS)
    await close()
  })

  test("only an Admin reads or changes them", async () => {
    const process = await start()
    const requests: [string, string, object?][] = [
      ["GET", PATH],
      ["GET", `${PATH}/usage`],
      ["PATCH", PATH, { expectedVersion: 1, concurrentCalls: 9 }],
      ["PUT", `${PATH}/providers/acme/credential`, { expectedVersion: 1, credential: clear }],
      ["POST", `${PATH}/providers/acme/test`, {}],
      ["POST", `${PATH}/reset`, { expectedVersion: 1 }],
    ]
    for (const [method, path, body] of requests) expect((await process.send(method, path, body, "robin")).status).toBe(403)
    expect((await process.read()).version).toBe(1)
    expect(acme.lists).toEqual([])
  })
})

describe("the test of a provider", () => {
  test("it asks for the list of models only, tells what that proves, and also works during a pause", async () => {
    const process = await start()
    await process.app.paidCalls.pause({ by: "alex", at: clock.now().toISOString(), reason: null })
    await expect(process.ask()).rejects.toMatchObject({ code: "paused" })
    expect(await process.check("deepseek")).toEqual({
      provider: "deepseek",
      baseUrl: deepseek.url,
      key: "stored",
      outcome: "listed",
      isKeyValid: null,
      httpStatus: 200,
      profiles: [{ name: "standard", model: "deepseek-flash", isListed: true }],
    })
    expect(await process.check("acme")).toMatchObject({ key: "none", outcome: "key_missing", httpStatus: null })
    expect(await process.check("acme", { key: "sk-simulated-wrong" })).toMatchObject({ key: "proposed", outcome: "refused", httpStatus: 401 })
    expect(await process.check("acme", { key: ENV_KEY, baseUrl: deepseek.url })).toMatchObject({ outcome: "listed", baseUrl: deepseek.url })
    // The stored key goes to no other address, and nothing was stored.
    expect((await process.send("POST", `${PATH}/providers/deepseek/test`, { baseUrl: acme.url })).status).toBe(400)
    expect((await process.send("POST", `${PATH}/providers/nobody/test`, {})).status).toBe(404)
    expect((await process.read()).version).toBe(1)
    expect([deepseek.calls, acme.calls]).toEqual([[], []])
    expect(deepseek.lists).toEqual([ENV_KEY, ENV_KEY])
  })

  test.each([
    [302, "moved"],
    [404, "no_list"],
    [402, "no_credit"],
    [429, "rate_limited"],
    [500, "unavailable"],
  ])("an answer %i is told as %s, without the words of the provider", async (status, outcome) => {
    const process = await start()
    deepseek.status = status
    expect(await process.check("deepseek")).toMatchObject({ outcome, httpStatus: status, profiles: [{ isListed: null }] })
    expect(answers.join()).not.toContain(VENDOR_WORDS)
  })
})

describe("the usage", () => {
  test("it counts by role and profile, tells unknown from zero, and leaves private reviews out", async () => {
    // The trace takes the time of the machine.
    const today = new Date().toISOString().slice(0, 10)
    const process = await start()
    await process.update({ expectedVersion: 1, roles: { skeptic: "expert" }, credentials: { acme: replace(ACME_KEY) } })
    const runs = [await startRun(ActorKind.Investigator, "one"), await startRun(ActorKind.Skeptic, "two"), await startRun(ActorKind.Skeptic, "review-one-0-0-1")]
    await process.ask(ActorKind.Investigator, runs[0]!.context, ModelPurpose.Judgment)
    deepseek.usage = undefined
    await process.ask(ActorKind.Investigator, runs[0]!.context, ModelPurpose.Judgment)
    await process.ask(ActorKind.Skeptic, runs[1]!.context)
    acme.status = 402
    await expect(process.ask(ActorKind.Skeptic, runs[1]!.context)).rejects.toMatchObject({ code: "misconfigured" })
    acme.status = 200
    await process.ask(ActorKind.Skeptic, runs[2]!.context)
    // The process stopped after the vendor was asked.
    const { context } = runs[1]!
    const record: ExecutionContext["trace"]["record"] = event => (event.name === TraceEventName.CallEnded ? Promise.reject(new Error("stopped")) : context.trace.record(event))
    await expect(process.ask(ActorKind.Skeptic, { ...context, trace: { ...context.trace, record } })).rejects.toThrow("stopped")

    const { lines, excludes } = await process.usage(`?from=${today}&to=${today}`)
    expect(lines).toMatchObject([
      { day: today, role: "investigator", profile: "standard", model: "deepseek/deepseek-flash", purpose: "judgment", calls: 2, failed: 0, unfinished: 0, isPaid: true, inputTokens: { known: 100, unknownCalls: 1 }, totalTokens: { known: 120, unknownCalls: 1 }, estimatedCostUsd: null },
      { day: today, role: "skeptic", profile: "expert", model: "acme/acme-medium", purpose: null, calls: 3, failed: 1, unfinished: 1, inputTokens: { known: 100, unknownCalls: 2 }, estimatedCostUsd: null },
    ])
    expect(lines).toHaveLength(2)
    expect(excludes).toEqual(["private_reviews", "index_maintenance"])
    expect(JSON.stringify(lines)).not.toContain("review")
    await Promise.all(runs.map(({ close }) => close()))
  })

  test("a payload with odd text counts, and an old period or a wrong one is told", async () => {
    const today = new Date().toISOString().slice(0, 10)
    const process = await start()
    const { context, close } = await startRun(ActorKind.Dream, "odd")
    const odd = `\u0000 "model":{"model":"acme/fake","profile":"x"} ,"failure":null ${"ß".repeat(3_000)}`
    await process.app.models.generation(ActorKind.Dream).generate({ ...request, messages: [{ role: "user", content: odd }] }, context)
    expect((await process.usage(`?from=${today}&to=${today}`)).lines).toMatchObject([{ role: "dream", profile: "standard", model: "deepseek/deepseek-flash", calls: 1, totalTokens: { known: 120, unknownCalls: 0 } }])
    expect((await process.usage("?from=2020-01-01&to=2020-01-31")).lines).toEqual([])
    for (const query of ["?from=2020-01-01&to=2020-02-01", "?from=2020-01-02&to=2020-01-01", "?from=yesterday"]) expect((await process.send("GET", `${PATH}/usage${query}`)).status).toBe(400)
    await close()
  })
})

describe("the prices", () => {
  const FLASH = "deepseek/deepseek-flash"
  const price = (input: number, cached: number | null, output: number) => ({ inputUsdPerMillion: input, cachedInputUsdPerMillion: cached, outputUsdPerMillion: output })
  const cached = (hits?: number) => ({ prompt_tokens: 1_000, completion_tokens: 100, total_tokens: 1_100, ...(hits !== undefined && { prompt_tokens_details: { cached_tokens: hits } }) })
  const today = () => new Date().toISOString().slice(0, 10)

  test("nothing has a price until an Admin enters one, and each call keeps the estimate of its moment, also after a restart", async () => {
    // The trace takes the time of the machine, and the analytics count up to the time of the application.
    const process = await start({ clock: systemClock })
    const { context, close } = await startRun(ActorKind.Skeptic, "investigate-1")
    const period = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() }
    const costs = async () => (await openedEvents()).flatMap(({ name, data }) => (name === TraceEventName.CallEnded ? [(data as { model: { estimatedCost?: number } }).model.estimatedCost] : []))
    const ask = () => process.ask(ActorKind.Skeptic, context)
    expect(await process.prices()).toMatchObject({ version: 1, canChange: true, prices: [], unpriced: ["acme/acme-medium", FLASH] })

    deepseek.usage = cached(400)
    await ask()
    expect(await costs()).toEqual([undefined])
    expect((await process.usage(`?from=${today()}&to=${today()}`)).lines).toMatchObject([{ calls: 1, estimatedCostUsd: null }])

    expect(await process.setPrices(1, { [FLASH]: price(2, 0.5, 8) })).toMatchObject({ version: 2, updatedBy: "alex", prices: [{ model: FLASH, ...price(2, 0.5, 8) }], unpriced: ["acme/acme-medium"] })
    await ask()
    // Without the number of cached tokens the cost is unknown as long as they have a price of their own.
    deepseek.usage = cached()
    await ask()
    await process.setPrices(2, { [FLASH]: price(10, null, 0) })
    await ask()
    deepseek.usage = undefined
    await ask()
    // The model that answers counts, whatever was asked for.
    ;[deepseek.usage, deepseek.answersAs] = [cached(0), "deepseek-flash-2"]
    await ask()
    const stored = [undefined, 0.0022, undefined, 0.01, undefined, undefined]
    expect(await costs()).toEqual(stored)

    const total = { known: 0.0122, unknownCalls: 4 }
    const tell = async (from: typeof process) => (await from.send("GET", `/api/analytics/usage?${new URLSearchParams(period)}`)).body
    const before = await tell(process)
    expect(before).toMatchObject({ totals: { calls: 6, estimatedCostUsd: total }, byModel: [{ model: FLASH, calls: 5, isPaid: true, estimatedCostUsd: { known: 0.0122, unknownCalls: 3 } }, { model: `${FLASH}-2`, calls: 1, estimatedCostUsd: { known: null, unknownCalls: 1 } }] })
    const { lines } = await process.usage(`?from=${today()}&to=${today()}`)
    expect(lines.map(({ model, estimatedCostUsd }) => [model, estimatedCostUsd])).toEqual([[FLASH, { known: 0.0122, unknownCalls: 3 }], [`${FLASH}-2`, null]])

    // Another price, a removed one and a new process change nothing that was called before.
    expect((await process.setPrices(3, { [FLASH]: price(500, 500, 500) })).version).toBe(4)
    expect(await process.setPrices(4, { [FLASH]: null })).toMatchObject({ version: 5, prices: [] })
    const next = await start({ clock: systemClock })
    const after = await tell(next)
    expect({ ...after, computedAt: null }).toEqual({ ...before, computedAt: null })
    expect(await costs()).toEqual(stored)
    // The new process uses what is committed now.
    await next.setPrices(5, { [`${FLASH}-2`]: price(1, 1, 0) })
    await next.ask(ActorKind.Skeptic, context)
    expect((await costs()).at(-1)).toBe(0.001)
    await close()
  })

  test("a change is checked, versioned and audited, and a reset leaves the prices", async () => {
    const process = await start()
    await process.setPrices(1, { [FLASH]: price(1, null, 2), "acme/other/name": price(0, 0, 0) })
    const refused = [
      [{ expectedVersion: 1, prices: { [FLASH]: null } }, 409, "somebody was faster"],
      [{ expectedVersion: 2, prices: { "nobody/model": price(1, 1, 1) } }, 400, "no such provider"],
      [{ expectedVersion: 2, prices: { deepseek: price(1, 1, 1) } }, 400, "no model"],
      [{ expectedVersion: 2, prices: { "deepseek/": price(1, 1, 1) } }, 400, "no model"],
      [{ expectedVersion: 2, prices: { constructor: price(1, 1, 1) } }, 400, "no provider either"],
      [{ expectedVersion: 2, prices: { [FLASH]: price(-1, 1, 1) } }, 400, "less than nothing"],
      [{ expectedVersion: 2, prices: { [FLASH]: { inputUsdPerMillion: 1 } } }, 400, "half a price"],
      [{ expectedVersion: 2, prices: Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`deepseek/${index}`, price(1, 1, 1)])) }, 400, "too many"],
    ] as const
    for (const [body, status, why] of refused) expect([why, (await process.send("PATCH", `${PATH}/prices`, body)).status]).toEqual([why, status])
    for (const [method, body] of [["GET", undefined], ["PATCH", { expectedVersion: 2, prices: {} }]] as const) expect((await process.send(method, `${PATH}/prices`, body, "robin")).status).toBe(403)
    const kept = [{ model: "acme/other/name", ...price(0, 0, 0) }, { model: FLASH, ...price(1, null, 2) }]
    const checked = (await process.send("PATCH", `${PATH}/prices`, { expectedVersion: 2, validateOnly: true, prices: { [FLASH]: null } })).body
    expect(checked).toMatchObject({ prices: [kept[0]] })
    expect(await process.prices()).toMatchObject({ version: 2, prices: kept })

    await process.update({ expectedVersion: 2, roles: { skeptic: "expert" } })
    await process.reset({ expectedVersion: 3 })
    expect(await process.prices()).toMatchObject({ version: 4, prices: kept })
    const traces = openDatabase(database.url)
    const changes = await traces.db.select().from(settingsChanges)
    await traces.close()
    expect(changes.filter(({ area, outcome }) => area === "models" && outcome === "applied").map(({ version, action, actor }) => [version, action, actor]).slice(-3)).toEqual([[2, "updated", { kind: "member", memberId: "alex" }], [3, "updated", { kind: "member", memberId: "alex" }], [4, "reset", { kind: "member", memberId: "alex" }]] as never)
  })

  test("without a key for the settings nothing can be entered, and it says so", async () => {
    const process = await start({ settingsKey: null })
    expect(await process.prices()).toMatchObject({ canChange: false, prices: [] })
    expect((await process.send("PATCH", `${PATH}/prices`, { expectedVersion: 0, prices: { [FLASH]: price(1, 1, 1) } })).status).not.toBe(200)
    expect((await process.prices()).prices).toEqual([])
  })
})

async function openedEvents() {
  const traces = openDatabase(database.url)
  const rows = await traces.db.select().from(traceEvents).orderBy(traceEvents.runId, traceEvents.sequence)
  await traces.close()
  return rows
}

describe("the addresses that a key and a prompt may go to", () => {
  test("whatever the operator did not approve is refused before anything is sent, also on this machine", async () => {
    const process = await start()
    const { hostname, port } = new URL(custom.url)
    const refused = [
      custom.url,
      `http://127.0.0.1:${port}/v1`,
      `http://${hostname}:${port}`,
      // Another path, port or scheme of an approved address is another address.
      deepseek.url.replace(/\/v1$/, "/v2"),
      `${deepseek.url}/more`,
      deepseek.url.replace("http:", "https:"),
      `${deepseek.url}?key=1`,
      deepseek.url.replace("http://", "http://a:b@"),
      "https://api.example.com",
      "http://10.0.0.1/v1",
      "http://169.254.169.254/latest",
      "http://[::1]:8080/v1",
      "file:///etc/hosts",
      "models",
    ]
    for (const baseUrl of refused) {
      const change = { expectedVersion: 1, providers: { deepseek: { baseUrl, keepKey: true } }, credentials: { deepseek: replace(NEW_KEY) } }
      const answers = [await process.send("PATCH", PATH, change), await process.send("PATCH", PATH, { ...change, validateOnly: true }), await process.send("POST", `${PATH}/providers/deepseek/test`, { baseUrl, key: NEW_KEY })]
      expect([baseUrl, ...answers.map(({ status, body }) => [status, body.error?.code])]).toEqual([baseUrl, ...answers.map(() => [400, "invalid_input"])])
      expect(answers[2]!.body.error.message).toContain("MODEL_ENDPOINT_ALLOWLIST")
    }
    expect([custom.lists, custom.calls, deepseek.lists, deepseek.calls]).toEqual([[], [], [], []])
    const { version, approvedBaseUrls } = await process.read()
    expect([version, approvedBaseUrls]).toEqual([1, [acme.url, deepseek.url].toSorted()])
    // The built-in addresses need no approval.
    expect(await process.check("deepseek")).toMatchObject({ outcome: "listed" })
    await process.ask()
    expect(deepseek.calls).toHaveLength(1)
  })

  test("an approved one works, and once the approval ended nothing goes there until an Admin chooses another", async () => {
    // Another spelling of the same address.
    const spelled = `${custom.url.replace("http://", "HTTP://")}/`
    const process = await start({ modelEndpoints: [spelled, `${deepseek.url}/`] })
    // Each address once, and the built-in one as it is spelled there.
    expect((await process.read()).approvedBaseUrls).toEqual([spelled, acme.url, deepseek.url].toSorted())
    expect(await process.check("deepseek", { key: ENV_KEY, baseUrl: custom.url })).toMatchObject({ outcome: "listed", baseUrl: custom.url })
    // The approval is no confirmation that the stored key may go there.
    expect((await process.send("PATCH", PATH, { expectedVersion: 1, providers: { deepseek: { baseUrl: custom.url } } })).status).toBe(400)
    await process.update({ expectedVersion: 1, providers: { deepseek: { baseUrl: custom.url, keepKey: true } } })
    await process.ask()
    expect([custom.calls.length, custom.lists.length, deepseek.calls.length]).toEqual([1, 1, 0])

    const later = await start()
    expect(roleIn(await later.read(), "skeptic")).toMatchObject({ provider: "deepseek", problem: "address_not_approved" })
    await expect(later.ask()).rejects.toMatchObject({ code: "misconfigured" })
    expect((await later.send("POST", `${PATH}/providers/deepseek/test`, {})).status).toBe(400)
    expect([custom.calls.length, custom.lists.length]).toEqual([1, 1])
    expect(await later.status()).toMatchObject({ model: { reason: "model_rejected", action: { operation: "updateModelSettings" } }, documents: { reason: "nothing_added" } })
    expect(await later.investigation()).toMatchObject({ reason: "model_rejected", isConfigured: false, component: { reason: "model_rejected" } })
    await later.reset({ expectedVersion: 2, keepKeys: true })
    // No role had a usable model, so the one that has it now waits for an Admin.
    await expect(later.ask()).rejects.toMatchObject({ code: "paused" })
    expect((await later.send("POST", "/api/runtime/paid-calls/resume", {})).status).toBe(200)
    await later.ask()
    expect([custom.calls.length, deepseek.calls.length]).toEqual([1, 1])
    expect(await later.investigation()).toMatchObject({ reason: "nothing_left", isConfigured: true })
  })
})

describe("the readiness of an investigation", () => {
  test("a key that only another role needs does not count, one of its own does, and storing it is enough", async () => {
    const process = await start()
    // The provider acme has no key.
    await process.update({ expectedVersion: 1, roles: { dream: "expert" } })
    expect((await process.status()).model).toMatchObject({ isConfigured: false, reason: "model_key_missing", providersWithoutKey: ["acme"] })
    const ready = { reason: "nothing_left", isConfigured: true, feature: { supported: "all", permitted: "all", configured: true, reason: "nothing_left" }, component: { reason: "nothing_left" } }
    expect(await process.investigation()).toMatchObject(ready)
    expect((await process.send("POST", "/api/runtime/work", { kind: "investigation" })).status).toBe(200)
    expect((await process.send("POST", "/api/runtime/work", { kind: "maintenance" })).status).toBe(409)
    await process.ask(ActorKind.Investigator)
    await expect(process.ask(ActorKind.Dream)).rejects.toMatchObject({ code: "misconfigured" })

    const missing = { reason: "model_key_missing", isConfigured: false, feature: { supported: "all", permitted: "all", configured: false, reason: "model_key_missing", action: { operation: "setModelCredential" } }, component: { reason: "model_key_missing" } }
    // The Skeptic checks every candidate, so nothing comes of an investigation without it either.
    for (const [index, role] of ["investigator", "skeptic"].entries()) {
      await process.update({ expectedVersion: 2 + index, roles: { investigator: null, skeptic: null, [role]: "expert" } })
      expect(await process.investigation()).toMatchObject(missing)
      // The reading of sources goes on.
      expect((await process.status()).documents.reason).toBe("nothing_added")
      await process.ask(ActorKind.Provider)
    }
    expect((await process.send("POST", "/api/runtime/work", { kind: "investigation" })).status).toBe(409)

    await process.credential("acme", { expectedVersion: 4, credential: replace(ACME_KEY) })
    expect(await process.investigation()).toMatchObject(ready)
    expect((await process.status()).model).toMatchObject({ isConfigured: true, providersWithoutKey: [] })
    await process.ask(ActorKind.Skeptic)
    expect(acme.calls).toMatchObject([{ key: ACME_KEY }])
  })

  test("a refused key counts for the role that has it, whichever role called last", async () => {
    const process = await start({ clock: systemClock })
    await process.credential("acme", { expectedVersion: 1, credential: replace(ACME_KEY) })
    await process.update({ expectedVersion: 2, roles: { dream: "expert" } })
    const { runtime } = process.app.investigations
    const basis = { source_refs: [{ source_id: "S-rule", locator: "L1" }], premise_refs: [], reason: "The line says so" }
    await historian(process.app).commit(ActorKind.Provider, "admit-rule", [{ type: "create", draft: draft({ basis }) }], [prepared("S-rule", "Exports are CSV\n")])

    // The Investigator is refused, and Dream calls last and works.
    deepseek.keys = [NEW_KEY]
    expect(await runtime.drain()).toMatchObject({ halted: true, completed: 0 })
    const works = await startRun(ActorKind.Dream, "check-1")
    await process.ask(ActorKind.Dream, works.context)
    await works.close()
    expect((await process.status()).model.reason).toBe("last_call_succeeded")
    expect(await process.investigation()).toMatchObject({ state: "unconfigured", reason: "model_rejected", isConfigured: true, component: { reason: "model_rejected" } })

    // The other way round: the failure of before stays with its task, and what Dream meets now is not about it.
    await process.credential("deepseek", { expectedVersion: 3, credential: replace(NEW_KEY) })
    acme.keys = []
    const refused = await startRun(ActorKind.Dream, "check-2")
    await expect(process.ask(ActorKind.Dream, refused.context)).rejects.toMatchObject({ code: "misconfigured" })
    await refused.close()
    acme.keys = [ACME_KEY]
    expect(await process.app.database.db.select({ failure: dispatches.failure }).from(dispatches)).toContainEqual({ failure: expect.objectContaining({ code: "misconfigured" }) })
    expect((await process.status()).model.reason).toBe("model_rejected")
    expect(await process.investigation()).toMatchObject({ reason: "queued", isConfigured: true, component: { reason: "queued" } })
  })
})
