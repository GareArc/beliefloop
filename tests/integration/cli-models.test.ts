// A command-line tool as a model of the composed application on PostgreSQL. SIMULATED: the tool, the sign-in and GitHub.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, OperationErrorCode, type RunKind, TraceEventName } from "../../contracts"
import { type Capabilities, type ModelPrices, type ModelSettings, type ModelUsageReport, type Readiness, SIMULATED_MEMBER_HEADER, type SystemStatus } from "../../contracts/http"
import { type Application, compose } from "../../src/composition"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { isSingleUser } from "../../src/infrastructure/postgres/member-store"
import { members } from "../../src/infrastructure/postgres/schema/members"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { type FakeTool, installTool, outputTurn } from "../cli-harness"
import { ControlledClock } from "../clock"
import { as } from "../contract/examples"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { traceHarness } from "../trace-harness"
import { request } from "../unit/models/support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf, spawnApp } from "./support"

setDefaultTimeout(60_000)
const PATH = "/api/settings/models"
const KEY = "CLI_TEST_KEY"
beforeAll(() => void (process.env[KEY] = "sk-simulated"))
afterAll(() => void delete process.env[KEY])

const configOf = (tool: ReturnType<typeof installTool>, roles: object = {}) =>
  JSON.stringify({
    profiles: {
      standard: { adapter: "openai-compatible", provider: "acme", model: "acme-medium", baseUrl: "http://127.0.0.1:9/v1", keyEnv: KEY },
      claude: { adapter: "cli", driver: "claude-code", model: "model-1" },
      local: { adapter: "transformers", model: "Xenova/multilingual-e5-small" },
    },
    installations: { "claude-code": tool.installation },
    generation: "standard",
    embedding: "local",
    roles,
  })

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Application[] = []
let tools: ReturnType<typeof installTool>[] = []
let logged: unknown[] = []
beforeEach(async () => {
  ;[open, tools, logged] = [[], [], []]
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(app => app.close()))
  await database.drop()
  tools.forEach(tool => tool.remove())
})

async function start(more: Partial<FakeTool> = {}, roles: object = {}) {
  const tool = installTool({ driver: "claude-code", turns: [], ...more })
  tools.push(tool)
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: "simulated-settings-key-of-32-characters", host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: (...entry) => void logged.push(entry), clock: new ControlledClock(Date.parse("2026-12-28T09:00:00.000Z")), github: new FakeGitHub([]), encoder: encoderA(), modelConfig: configOf(tool, roles), backgroundWork: "off" },
  )
  open.push(app)
  async function send(method: string, path: string, body?: object) {
    const response = await app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: "alex", "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
    return { status: response.status, body: (await response.json()) as any }
  }
  const get = async <T>(path: string): Promise<T> => (await send("GET", path)).body
  const generate = (role: ActorKind = ActorKind.Skeptic, context = simulatedExecution({ taskId: "task-1", trace: new SimulatedTrace(), ...as(role) })) => app.models.generation(role).generate(request, context)
  return { app, tool, send, get, generate, read: () => get<ModelSettings>(PATH) }
}
const roleIn = (view: ModelSettings, role: ActorKind | RunKind) => view.roles.find(found => found.role === role)!

async function addMember(id: string, disabledAt: string | null = null) {
  const own = openDatabase(database.url)
  const now = new Date().toISOString()
  try {
    await own.db.insert(members).values({ id, issuer: "https://accounts.example.com", subject: id, email: `${id}@example.com`, googleName: id, role: "member", firstSignedInAt: now, lastSignedInAt: now, disabledAt })
  } finally {
    await own.close()
  }
}

test("an Admin assigns the tool to one role, which then answers, and every other role keeps its API", async () => {
  const { send, read, tool, generate, get } = await start({ turns: [outputTurn({ answer: "yes" })] })
  const before = await read()
  expect(before.profiles.find(({ name }) => name === "claude")).toMatchObject({ provider: "claude-code", model: "model-1", origin: "built_in" })
  expect(before.providers.map(({ name }) => name)).toEqual(["acme"])
  // Nobody uses it yet, so nobody started it.
  expect(tool.log()).toEqual([])

  const changed = await send("PATCH", PATH, { expectedVersion: before.version, roles: { skeptic: "claude" } })
  expect(changed.status).toBe(200)
  expect(roleIn(changed.body, "skeptic")).toMatchObject({ profile: "claude", provider: "claude-code", model: "model-1", source: "assigned", problem: null })
  expect(roleIn(changed.body, "dream")).toMatchObject({ profile: "standard", problem: null })
  expect(await generate()).toMatchObject({ type: "output", output: { answer: "yes" } })
  // The API of the others is closed here, and the tool does not stand in for it.
  await expect(generate(ActorKind.Dream)).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(tool.turns()).toHaveLength(1)
  expect((await get<Readiness>("/api/setup/readiness")).prerequisites.filter(({ state }) => state === "blocked").map(({ id }) => id as string)).not.toContain("models")
  // Back again is a change of one selection.
  const back = await send("PATCH", PATH, { expectedVersion: changed.body.version, roles: { skeptic: null } })
  expect(roleIn(back.body, "skeptic")).toMatchObject({ profile: "standard" })
})

test("nobody changes a tool over HTTP, neither what it runs nor an address, a key or a price for it", async () => {
  const { send, read, get } = await start()
  const { version } = await read()
  const refused = [
    await send("PATCH", PATH, { expectedVersion: version, profiles: { claude: { model: "other" } } }),
    await send("PATCH", PATH, { expectedVersion: version, profiles: { mine: { provider: "claude-code", model: "other" } } }),
    await send("PATCH", PATH, { expectedVersion: version, providers: { "claude-code": { baseUrl: "https://models.example.com/v1" } } }),
    await send("PUT", `${PATH}/providers/claude-code/credential`, { expectedVersion: version, credential: { action: "replace", value: "sk-simulated" } }),
    await send("PATCH", PATH, { expectedVersion: version, profiles: { mine: { provider: "acme", model: "m", executable: "/bin/sh" } } }),
  ]
  for (const { status } of refused) expect([400, 404, 409, 422]).toContain(status)
  expect(refused[0]!.body.error.message).toContain("only the operator can change it, in models.yaml")
  expect((await read()).version).toBe(version)
  expect((await get<ModelPrices>(`${PATH}/prices`)).unpriced).toEqual(["acme/acme-medium"])
  expect(JSON.stringify(await read())).not.toContain("/home")
})

describe("a tool that cannot answer", () => {
  test("lets the server start, blocks its own role with a reason, and says at the log what to do", async () => {
    const { read, get, generate, tool } = await start({ login: "none" }, { skeptic: "claude" })
    const view = await read()
    expect([roleIn(view, "skeptic").problem, roleIn(view, "dream").problem]).toEqual(["installation_unavailable", null])
    expect(logged).toContainEqual(["command_line_model_unavailable", { role: "skeptic", installation: "claude-code", reason: "Claude Code is not signed in" }])
    expect((await get<SystemStatus>("/api/status")).investigation).toBeDefined()
    expect((await get<Capabilities>("/api/capabilities")).features.length).toBeGreaterThan(0)
    await expect(generate()).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured, message: "Claude Code is not signed in" })
    expect(tool.turns()).toEqual([])
  })

  test("ends to answer as soon as a second person can work here, and one who left does not count", async () => {
    const { generate, tool } = await start({ turns: [outputTurn({ answer: "yes" }), outputTurn({ answer: "yes" })] }, { skeptic: "claude" })
    const own = openDatabase(database.url)
    try {
      expect(await isSingleUser(own)).toBe(true)
      await addMember("member-1")
      await addMember("member-2", new Date().toISOString())
      expect(await isSingleUser(own)).toBe(true)
      expect(await generate()).toMatchObject({ type: "output" })
      await addMember("member-3")
      expect(await isSingleUser(own)).toBe(false)
    } finally {
      await own.close()
    }
    await expect(generate()).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured, message: expect.stringContaining("more than one active member") })
    expect(tool.turns()).toHaveLength(1)
  })
})

test("usage counts each call of the tool once, with its tokens and without a price", async () => {
  const { generate, get } = await start({ turns: [outputTurn({ answer: "yes" }), outputTurn({ answer: "yes" }, { usage: null }), outputTurn({ answer: "yes" }, { fault: "second_request" })] }, { skeptic: "claude" })
  const own = openDatabase(database.url)
  try {
    const { recorder } = traceHarness(createPostgresTraceStore(own), async () => {})
    const context = simulatedExecution({ taskId: "usage", ...as(ActorKind.Skeptic), trace: { recorder } })
    await context.trace.record({ name: TraceEventName.RunStarted, data: { invocation: { taskId: "usage", causes: context.causes, actor: context.actor, budget: context.budget } } })
    await generate(ActorKind.Skeptic, context)
    await generate(ActorKind.Skeptic, context)
    await expect(generate(ActorKind.Skeptic, context)).rejects.toThrow("a second time")
  } finally {
    await own.close()
  }
  // Three were asked for, and the last one made a fourth. Two of them do not say what they used.
  const known = (tokens: number) => ({ known: tokens, unknownCalls: 2 })
  expect((await get<ModelUsageReport>(`${PATH}/usage`)).lines).toEqual([
    expect.objectContaining({ role: "skeptic", profile: "claude", model: "claude-code/model-1", calls: 4, failed: 2, isPaid: true, inputTokens: known(200), outputTokens: known(30), totalTokens: known(230), estimatedCostUsd: null }),
  ])
})

test("the command for the account hands the terminal to the vendor's own command and needs no database", async () => {
  const tool = installTool({ driver: "claude-code", turns: [] })
  tools.push(tool)
  const { code, output } = await spawnApp({ DATABASE_URL: "" }, ["src/main.ts", "model-account", "status", "nobody"]).exit()
  expect(code).not.toBe(0)
  expect(output).toContain("Installations in models.yaml: claude-code")
})
