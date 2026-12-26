// The model settings over HTTP on the composed application and PostgreSQL. SIMULATED: two vendors that answer on
// localhost and count what they are asked, the sign-in and GitHub. Each composed application stands for one process.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type ExecutionContext, ModelPurpose, type RunBudget, TraceEventName } from "../../contracts"
import { type ModelProviderCheck, type ModelSettings, type ModelUsageReport, SIMULATED_MEMBER_HEADER, type SystemStatus } from "../../contracts/http"
import { type Application, compose } from "../../src/composition"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { traceEvents } from "../../src/infrastructure/postgres/schema/trace"
import { settings, settingsChanges } from "../../src/infrastructure/postgres/schema/settings"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { ControlledClock } from "../clock"
import { as } from "../contract/examples"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { traceHarness } from "../trace-harness"
import { request } from "../unit/models/support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)

const SETTINGS_KEY = "simulated-settings-key-of-32-characters"
const [ENV_KEY, NEW_KEY, ACME_KEY] = ["sk-simulated-env", "sk-simulated-new", "sk-simulated-acme"]
const VENDOR_WORDS = "kestrel says no"
const PATH = "/api/settings/models"

// Knows some keys, and names what it was asked: the key and the model of each generation.
function startVendor(...keys: string[]) {
  const vendor = { keys, calls: [] as { key: string; model: string; maxTokens: number }[], lists: [] as string[], status: 200, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } as object | undefined }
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
      return Response.json({ model, choices: [{ message: { role: "assistant", content: '{"answer":"yes"}' }, finish_reason: "stop" }], usage: vendor.usage })
    },
  })
  afterAll(() => server.stop(true))
  return Object.assign(vendor, { url: server.url.href.replace(/\/$/, "/v1") })
}
const deepseek = startVendor(ENV_KEY, NEW_KEY)
const acme = startVendor(ACME_KEY)

const VARIABLES = ["MODELS_TEST_KEY", "MODELS_TEST_ACME_KEY"] as const
const MODELS = `
profiles:
  standard: { adapter: deepseek, model: deepseek-flash, baseUrl: "${deepseek.url}", keyEnv: ${VARIABLES[0]} }
  expert: { adapter: openai-compatible, provider: acme, model: acme-medium, baseUrl: "${acme.url}", keyEnv: ${VARIABLES[1]} }
  local: { adapter: transformers, model: Xenova/multilingual-e5-small }
generation: standard
embedding: local
concurrentCalls: 2
`

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Application[] = []
let logged: unknown[] = []
let answers: string[] = []
beforeEach(async () => {
  deepseek.keys = [ENV_KEY, NEW_KEY]
  for (const vendor of [deepseek, acme]) Object.assign(vendor, { calls: [], lists: [], status: 200, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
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
async function start({ settingsKey = SETTINGS_KEY as string | null, clock: own = clock } = {}) {
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey, host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: (...entry) => void logged.push(entry), clock: own, github: new FakeGitHub([]), encoder: encoderA(), modelConfig: MODELS, backgroundWork: "full" },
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
    reset: (body: object) => ok<ModelSettings>("POST", `${PATH}/reset`, body),
    usage: (query = "") => ok<ModelUsageReport>("GET", `${PATH}/usage${query}`),
    status: () => ok<SystemStatus>("GET", "/api/status"),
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
    expect(roleIn(changed, "skeptic")).toEqual({ role: "skeptic", profile: "expert", source: "assigned", provider: "acme", model: "acme-medium", problem: null })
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
    const early = modelSettings.update({ ...request, expectedVersion: 2 }, { providers: { acme: { baseUrl: "https://models.example.com/v1" } } })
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
    expect(reset.providers.map(({ credential }) => credential.isSet)).toEqual([true, true])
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
      expect((await reader.status()).model).toMatchObject({ reason: "model_key_missing", action: { code: "store_model_key", by: "admin", operation: "setModelCredential" } })
    }
    expect(deepseek.calls).toEqual([])
    // The restarted process says which variable has a value that no longer counts.
    expect(logged).toContainEqual(["environment_ignored", expect.objectContaining({ variables: [VARIABLES[0]] })])
    expect(JSON.stringify(logged)).not.toContain(ENV_KEY)
  })

  test("a key that is added makes work possible without a restart, and the status says so", async () => {
    delete process.env[VARIABLES[0]]
    const started = await start()
    expect((await started.status()).model).toMatchObject({ isConfigured: false, missingSettings: [VARIABLES[0]] })
    await expect(started.ask()).rejects.toMatchObject({ code: "misconfigured" })
    await started.credential("deepseek", { expectedVersion: 0, credential: replace(NEW_KEY) })
    expect((await started.status()).model).toMatchObject({ isConfigured: true, missingSettings: [], reason: "never_called" })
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
    [429, "unavailable"],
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

async function openedEvents() {
  const traces = openDatabase(database.url)
  const rows = await traces.db.select().from(traceEvents).orderBy(traceEvents.runId, traceEvents.sequence)
  await traces.close()
  return rows
}
