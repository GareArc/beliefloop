// A regression test of the architecture: a refused model configuration stops exactly the work that is made with it, and only a
// change of that configuration lets it go on. A normal start, PostgreSQL and the stored settings are real, and every change goes
// over HTTP. SIMULATED: the vendors, which refuse a key, an address or a model on demand, GitHub, the encoder and the sign-in.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { DOCUMENTS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { answerAsVendor, type VendorOptions } from "../simulated-vendor"
import { conclude, createFinding, discuss, publishedBy } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { LOCAL_EMBEDDING, type ModelDefaults } from "../../src/infrastructure/models"

setDefaultTimeout(90_000)

type Asked = { address: string; key: string; model: string }
let accepts: (asked: Asked) => boolean = () => true
const answers: VendorOptions = { isUrgent: false, skepticAsks: false, asked: [] }
// Every address is a path of one server.
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    // It offers no list of its models, for which the server asks when one is chosen.
    if (request.method === "GET") return new Response(null, { status: 404 })
    const { model, messages } = (await request.json()) as { model: string; messages: { role: string; content: string }[] }
    const address = new URL(request.url).pathname.split("/")[1]!
    const key = (request.headers.get("authorization") ?? "").replace("Bearer ", "")
    if (!accepts({ address, key, model })) return new Response(`kestrel says no to ${key}`, { status: 401 })
    return Response.json(answerAsVendor(messages, answers))
  },
})
afterAll(() => vendor.stop(true))
const at = (address: string) => `${vendor.url.origin}/${address}/v1`

const KEYS = { ISOLATION_SHARED_KEY: "sk-simulated-shared", ISOLATION_DREAM_KEY: "sk-simulated-dream", ISOLATION_HELPER_KEY: "sk-simulated-helper", ISOLATION_SPARE_KEY: "sk-simulated-spare" }
Object.assign(process.env, KEYS)
// The Provider shares an address and a key with the two roles that investigate, and has a model of its own. Dream and the
// assistant share nothing with anybody, and nobody uses the last profile.
const MODELS: ModelDefaults = {
  profiles: {
    standard: { adapter: "deepseek", model: "standard-1", baseUrl: at("shared"), keyEnv: "ISOLATION_SHARED_KEY" },
    reading: { adapter: "deepseek", model: "reading-1", baseUrl: at("shared"), keyEnv: "ISOLATION_SHARED_KEY" },
    checking: { adapter: "openai-compatible", provider: "checker", model: "checking-1", baseUrl: at("checker"), keyEnv: "ISOLATION_DREAM_KEY" },
    helping: { adapter: "openai-compatible", provider: "helper", model: "helping-1", baseUrl: at("helper"), keyEnv: "ISOLATION_HELPER_KEY" },
    spare: { adapter: "openai-compatible", provider: "spare", model: "spare-1", baseUrl: at("spare"), keyEnv: "ISOLATION_SPARE_KEY" },
  },
  generation: "standard",
  roles: { provider: "reading", dream: "checking", assistant: "helping" },
  embedding: LOCAL_EMBEDDING,
}
const PATH = "/api/settings/models"

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let logged: unknown[] = []
let told: string[] = []
// One run at a time, so that the first refusal of a role comes before its second task.
beforeEach(async () => {
  ;[accepts, logged, told] = [() => true, [], []]
  database = await createEmptyDatabase()
  app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: "simulated-settings-key-of-32-characters", modelEndpoints: [at("corrected")], host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: (...entry) => void logged.push(entry), settings: { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 20, concurrentRuns: 1 }, github: new FakeGitHub([]), encoder: encoderA(), modelDefaults: MODELS },
  )
})
afterEach(async () => {
  await app.investigations.runtime.stop()
  await app.close()
  await database.drop()
})

async function send(method: string, path: string, body?: object) {
  const response = await app.api.request(path, { method, headers: { "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
  const text = await response.text()
  told.push(text)
  return { status: response.status, body: text.startsWith("{") ? (JSON.parse(text) as any) : null }
}
const version = async () => (await send("GET", PATH)).body.version as number
async function change(path: string, content: object, method = "PATCH") {
  const answer = await send(method, `${PATH}${path}`, { expectedVersion: await version(), ...content })
  expect([path, answer.status, answer.body?.error ?? null]).toEqual([path, 200, null])
}
const storeKey = (provider: string, value: string) => change(`/providers/${provider}/credential`, { credential: { action: "replace", value } }, "PUT")
const price = (input: number) => ({ inputUsdPerMillion: input, cachedInputUsdPerMillion: null, outputUsdPerMillion: 1 })

const rows = async (query: string) => Array.from(await app.database.db.execute(sql.raw(query))) as Record<string, any>[]
// The runs that asked a vendor, by the work that they belong to.
let counted = 0
async function askedSince(): Promise<string[]> {
  const calls = await rows(`select r.task_id, begun.data -> 'invocation' -> 'actor' ->> 'kind' as role, begun.data -> 'invocation' -> 'actor' ->> 'id' as id
    from trace_events e join trace_runs r using (run_id) join trace_events begun on begun.run_id = e.run_id and begun.sequence = 0
    where e.name = 'call.started' and e.data -> 'model' ->> 'profile' is not null order by e.timestamp`)
  const fresh = calls.slice(counted)
  counted = calls.length
  return fresh.map(({ role, id }) => (role === "provider" ? id : role)).toSorted()
}
// Offers every kind of work once, as the server does on each of its polls.
let conversation = ""
async function work(): Promise<string[]> {
  await app.sources.drain()
  await app.interaction.processResolutions()
  await app.investigations.runtime.drain()
  await app.investigations.maintenance.pass()
  await send("POST", `/api/me/assistant/conversations/${conversation}/messages`, { text: "Which limit holds?" })
  return askedSince()
}
const halted = async () => ({
  documents: app.sources.isHalted(),
  conclusions: app.interaction.isHalted(),
  investigation: await app.investigations.runtime.isHalted(),
  dream: await app.investigations.maintenance.isHalted(),
  // The one that no other view tells.
  assistant: (await send("GET", "/api/capabilities")).body.features.find(({ id }: { id: string }) => id === "assistant").reason === "model_rejected",
})
const EVERY = { documents: true, conclusions: true, investigation: true, dream: true, assistant: true }

// One of each kind of work waits, and the vendor has refused it.
async function haltEverything() {
  counted = 0
  await app.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
  await app.sources.drain()
  const ticket = await publishedBy(app.interaction, await (await createFinding(app.database)).approve())
  await discuss(app.interaction, ticket.id)
  await conclude(app.interaction, ticket.id)
  await app.sources.addDocument({ name: DOCUMENTS.exception.name, content: DOCUMENTS.exception.text })
  await app.memory.sync.catchUp()
  conversation = (await send("POST", "/api/me/assistant/conversations", { title: null })).body.conversation.id
  await askedSince()
  accepts = () => false
  expect(await work()).toEqual(["assistant", "dream", "human-provider", "investigator", "skeptic", "text-provider"])
  expect(await halted()).toEqual(EVERY)
  expect(await work()).toEqual([])
}

describe("work that a provider refused", () => {
  // Every change stays refused, so whoever takes it for a correction asks once more and stops again.
  test("asks again after a change of what its own calls are made with, once, and after no other one", async () => {
    await haltEverything()
    const PROVIDER = ["text-provider", "human-provider"]
    const INVESTIGATING = ["investigator", "skeptic"]
    const changes: [what: string, change: () => Promise<void>, asks: string[]][] = [
      ["a price is entered", () => change("/prices", { prices: { "deepseek/standard-1": price(1), "checker/checking-1": price(1) } }), []],
      ["a price is changed", () => change("/prices", { prices: { "deepseek/standard-1": price(2) } }), []],
      ["a price is removed", () => change("/prices", { prices: { "deepseek/standard-1": null } }), []],
      ["more calls run at once", () => change("", { concurrentCalls: 7 }), []],
      ["a profile that nobody uses is added", () => change("", { profiles: { extra: { provider: "spare", model: "extra-1" } } }), []],
      ["a profile that nobody uses changes", () => change("", { profiles: { spare: { model: "spare-2" } } }), []],
      ["the key of a provider that nobody uses changes", () => storeKey("spare", "sk-simulated-spare-2"), []],
      ["the assistant gets another model", () => change("", { profiles: { helping: { model: "helping-2" } } }), ["assistant"]],
      ["the assistant gets another key", () => storeKey("helper", "sk-simulated-helper-2"), ["assistant"]],
      ["Dream gets another key", () => storeKey("checker", "sk-simulated-dream-2"), ["dream"]],
      ["the model of the Provider changes", () => change("", { profiles: { reading: { model: "reading-2" } } }), PROVIDER],
      ["the shared key changes", () => storeKey("deepseek", "sk-simulated-shared-2"), [...PROVIDER, ...INVESTIGATING]],
      ["the same shared key is stored again, because its account got credit", () => storeKey("deepseek", "sk-simulated-shared-2"), [...PROVIDER, ...INVESTIGATING]],
      ["the shared address changes", () => change("", { providers: { deepseek: { baseUrl: at("corrected"), keepKey: true } } }), [...PROVIDER, ...INVESTIGATING]],
      ["one of two roles gets another profile", () => change("", { roles: { skeptic: "extra" } }), ["skeptic"]],
      ["the default profile changes, which one role still uses", () => change("", { generation: "spare" }), ["investigator"]],
      ["the assistant uses a profile of another provider", () => change("", { roles: { assistant: "standard" } }), ["assistant"]],
      ["everything is reset, which leaves Dream as it is", () => change("/reset", { keepKeys: true }, "POST"), ["assistant", ...PROVIDER, ...INVESTIGATING]],
    ]
    for (const [what, change, asks] of changes) {
      await change()
      expect([what, await work(), await halted()]).toEqual([what, asks.toSorted(), EVERY])
      expect([what, await work()]).toEqual([what, []])
      expect([what, (await send("GET", "/api/status")).body.model.reason]).toEqual([what, "model_rejected"])
    }
  })

  test("goes on in the same process once its key, its address or its model is corrected, and leaves the rest where it is", async () => {
    await haltEverything()
    accepts = ({ address, key, model }) => (address === "shared" && key === "sk-simulated-corrected") || (address === "corrected" && key === "sk-simulated-corrected") || model === "checking-2"
    // Something else first, which corrects nothing.
    await change("/prices", { prices: { "deepseek/standard-1": price(1) } })
    await change("", { roles: { assistant: "spare" } })
    expect(await work()).toEqual(["assistant"])
    expect(await halted()).toEqual(EVERY)

    await storeKey("deepseek", "sk-simulated-corrected")
    expect(new Set(await work())).toEqual(new Set(["text-provider", "human-provider", "investigator", "skeptic"]))
    expect(await halted()).toEqual({ documents: false, conclusions: false, investigation: false, dream: true, assistant: true })
    await change("", { profiles: { checking: { model: "checking-2" } } })
    expect(new Set(await work())).toEqual(new Set(["dream"]))
    expect(await halted()).toMatchObject({ dream: false, assistant: true })

    // The address goes wrong and is corrected.
    accepts = ({ address }) => address === "corrected"
    await app.sources.addDocument({ name: "Another rule", content: "Attachments of the archive are limited to 5 MB." })
    expect(await work()).toContain("text-provider")
    expect(await halted()).toMatchObject({ documents: true })
    await change("/prices", { prices: { "deepseek/standard-1": price(3) } })
    expect(await work()).toEqual([])
    await change("", { providers: { deepseek: { baseUrl: at("corrected"), keepKey: true } } })
    expect(await work()).toContain("text-provider")
    expect(await halted()).toMatchObject({ documents: false, investigation: false })
    expect(await rows("select state from intake_deliveries where state <> 'admitted' and state <> 'empty'")).toEqual([])
    // Nothing was done twice.
    expect(await rows("select operation_id from commits group by operation_id having count(*) > 1")).toEqual([])
  })

  test("neither goes on during a pause nor ends it, whatever changes", async () => {
    await haltEverything()
    await send("POST", "/api/runtime/paid-calls/pause", { reason: "The bill" })
    accepts = () => true
    await change("/prices", { prices: { "deepseek/standard-1": price(1) } })
    await change("", { concurrentCalls: 3, profiles: { helping: { model: "helping-2" } } })
    for (const provider of ["deepseek", "checker", "helper"]) await storeKey(provider, "sk-simulated-corrected")
    expect(await work()).toEqual([])
    expect((await app.paidCalls.state()).isPaused).toBe(true)
    await send("POST", "/api/runtime/paid-calls/resume", {})
    expect(new Set(await work())).toEqual(new Set(["assistant", "text-provider", "dream", "human-provider", "investigator", "skeptic"]))
  })

  test("takes a change that came too late for none, and one of two at the same time for one", async () => {
    await haltEverything()
    const present = await version()
    const late = { expectedVersion: present - 1, credential: { action: "replace", value: "sk-simulated-late" } }
    expect((await send("PUT", `${PATH}/providers/deepseek/credential`, late)).status).toBe(409)
    expect(await work()).toEqual([])
    const both = await Promise.all(["one", "two"].map(name => send("PUT", `${PATH}/providers/checker/credential`, { expectedVersion: present, credential: { action: "replace", value: `sk-simulated-${name}` } })))
    expect(both.map(({ status }) => status).toSorted()).toEqual([200, 409])
    expect(await version()).toBe(present + 1)
    expect(await work()).toEqual(["dream"])
    // Each change is recorded by name, also the ones that were refused.
    expect(await rows("select outcome, keys from settings_changes where area = 'models' order by id desc limit 3")).toEqual(expect.arrayContaining([{ outcome: "applied", keys: ["checker"] }, { outcome: "conflict", keys: ["checker"] }, { outcome: "conflict", keys: ["deepseek"] }]))
  })

  test("tells nobody a key or what follows from one", async () => {
    await haltEverything()
    await storeKey("deepseek", "sk-simulated-corrected")
    await work()
    for (const path of ["/api/status", "/api/runtime", "/api/capabilities", PATH, "/api/settings", "/api/settings/changes", `${PATH}/prices`]) await send("GET", path)
    const [{ secrets }] = (await rows("select secrets from settings where area = 'models'")) as [{ secrets: Record<string, string> }]
    const hidden = [...Object.values(KEYS), "sk-simulated-corrected", ...Object.values(secrets)]
    const traced = JSON.stringify(await rows("select data::text, links::text from trace_events"))
    for (const place of [JSON.stringify(logged), told.join(), traced]) for (const secret of hidden) expect(place).not.toContain(secret)
    expect(Object.keys(secrets)).toHaveLength(4)
  })
})
