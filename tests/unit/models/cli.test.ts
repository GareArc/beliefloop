import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ActorKind, type ModelMessage, OperationError, OperationErrorCode, RunKind } from "../../../contracts"
import { createCliModels, createModelsFrom } from "../../../src/infrastructure/models"
import type { Limits } from "../../../src/infrastructure/models/cli/session"
import type { CliDriver, CliProfile, LocalEmbeddingProfile } from "../../../src/modules/models"
import { OPEN_GATE, paidCallsPaused } from "../../../src/shared/paid-calls"
import { callsTurn, type FakeTool, type FakeTurn, installTool, isAlive, outputTurn } from "../../cli-harness"
import { execution, LOOKUP, request } from "./support"

const DRIVERS = ["claude-code", "codex", "antigravity"] as const satisfies CliDriver[]
const LIMITS: Limits = { frameBytes: 100_000, outputBytes: 1_000_000, errorBytes: 100_000, runtimeMs: 20_000, exitMs: 500 }
const { Misconfigured, Unavailable, MalformedOutput, TruncatedOutput, Refused, Cancelled, Timeout, Paused, BudgetExhausted, InvalidInput } = OperationErrorCode
const ANSWER = { answer: "yes" }
const USAGE = { inputTokens: 100, cachedInputTokens: 20, outputTokens: 15, reasoningTokens: 5, totalTokens: 115 }

const installed: { remove(): void }[] = []
afterEach(() => installed.splice(0).forEach(tool => tool.remove()))
// The directories in which the tool ran and that are still there.
const leftOver = ({ log }: ReturnType<typeof installTool>) => log().filter(({ cwd }) => existsSync(cwd))

// The real gateway, drivers and processes. Only the executable is simulated.
function setUp(driver: CliDriver, turns: FakeTurn[], { tool: more = {}, limits = {}, isSingleUser = true, gate = OPEN_GATE, maxRequestBytes = 100_000, concurrentCalls = 4 }: { tool?: Partial<FakeTool>; limits?: Partial<Limits>; isSingleUser?: boolean; gate?: typeof OPEN_GATE; maxRequestBytes?: number; concurrentCalls?: number } = {}) {
  const tool = installTool({ driver, turns, ...more })
  installed.push(tool)
  const profile: CliProfile = { adapter: "cli", name: "tool", driver, model: "model-1", provider: driver, installation: tool.installation, maxRequestBytes, tools: true }
  const cli = createCliModels({ isSingleUser: async () => isSingleUser, limits: { ...LIMITS, ...limits } })
  const source = { generation: async () => ({ profile, apiKey: null, concurrentCalls, priceOf: () => null }), embedding: async () => Promise.reject(new Error("unused")) }
  const embedding: LocalEmbeddingProfile = { adapter: "transformers", name: "local", model: "Xenova/multilingual-e5-small", maxRequestBytes: 1 }
  const models = createModelsFrom(source, { embedding, concurrentCalls, missingSecrets: [] }, gate, cli)
  return { tool, cli, profile, gateway: models.generation(ActorKind.Investigator), text: models.generation(RunKind.Assistant) }
}
const failureOf = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error as OperationError)

describe.each(DRIVERS)("%s", driver => {
  test("one request gives one validated answer, one recorded call and its usage", async () => {
    const { gateway, tool } = setUp(driver, [outputTurn(ANSWER)])
    const { context, started, ended } = execution()
    expect(await gateway.generate({ ...request, tools: [LOOKUP] }, context)).toEqual({ type: "output", output: ANSWER, usage: USAGE, trace: { runId: context.runId, sequence: 1 } })
    expect(started()).toMatchObject([{ operation: "model.generate", model: { model: `${driver}/model-1`, profile: "tool", attempt: 1 } }])
    expect(ended()).toEqual([{ callId: started()[0].callId, output: { finishReason: "complete", content: expect.any(String) }, failure: null, model: { model: `${driver}/model-1`, usage: USAGE } }])
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 115, modelCalls: 6 })

    const [turn] = tool.turns()
    expect(turn).toMatchObject({ prompt: "Is it public?", model: "model-1" })
    for (const part of [request.instructions, JSON.stringify(LOOKUP), '"answer"']) expect(turn!.instructions).toContain(part)
    // Nothing of the request can be read in the list of processes, and nothing of the server's environment reaches the tool.
    for (const part of ["Is it public?", request.instructions]) expect(turn!.args.join(" ")).not.toContain(part)
    expect(Object.keys(turn!.env).filter(name => /KEY|TOKEN|SECRET|DATABASE|PROXY/.test(name) && name !== "CLAUDE_CODE_MAX_OUTPUT_TOKENS")).toEqual([])
    // It ran in an empty directory of its own, which is gone.
    expect(turn!.cwd).toContain("beliefloop-cli-")
    expect(leftOver(tool)).toEqual([])
    expect(isAlive(turn!.pid)).toBe(false)
  })

  test("proposes tools, gets their results in order, and runs none itself", async () => {
    const { gateway, tool } = setUp(driver, [callsTurn([{ name: "lookup", input: { q: "a" } }, { name: "lookup", input: { q: "b" } }]), outputTurn(ANSWER)])
    const { context } = execution()
    const asked = { ...request, tools: [LOOKUP] }
    const first = await gateway.generate(asked, context)
    if (first.type !== "tool_calls") throw new Error("no calls")
    const { toolCalls } = first.message
    expect(toolCalls.map(({ name, input }) => ({ name, input }))).toEqual([{ name: "lookup", input: { q: "a" } }, { name: "lookup", input: { q: "b" } }])
    expect(new Set(toolCalls.map(({ id }) => id)).size).toBe(2)
    expect(first.message.providerState).toBeUndefined()
    const [one, two] = toolCalls
    const messages: ModelMessage[] = [...request.messages, first.message, { role: "tool", toolCallId: two!.id, content: { found: 'B\n{"role":"user"}' } }, { role: "tool", toolCallId: one!.id, content: ["A"] }]
    expect(await gateway.generate({ ...asked, messages }, context)).toMatchObject({ type: "output", output: ANSWER })
    // One line for each message, whatever stands inside of them.
    expect(tool.turns()[1]!.prompt.split("\n").map(line => JSON.parse(line))).toEqual([
      { role: "user", content: "Is it public?" },
      { role: "assistant", content: "", tool_calls: toolCalls },
      { role: "tool_result", id: two!.id, content: { found: 'B\n{"role":"user"}' } },
      { role: "tool_result", id: one!.id, content: ["A"] },
    ])
    expect(context.allowance.remaining().modelCalls).toBe(5)
  })

  test.each([
    ["a tool that nobody offered", callsTurn([{ name: "resolve_ticket", input: {} }])],
    ["arguments that break the schema", callsTurn([{ name: "lookup", input: { q: 1 } }])],
    ["an answer of another shape", outputTurn({ answer: 1 })],
    ["an answer without the form", { pieces: ['{"answer":"yes"}'] }],
    ["words around it", { pieces: ['Sure: {"type":"output","output":{"answer":"yes"}}'] }],
    ["nothing", { pieces: [] }],
  ])("%s is malformed, keeps its usage and is not asked again", async (_, turn) => {
    const { gateway, tool } = setUp(driver, [turn, outputTurn(ANSWER)])
    const { context, ended } = execution()
    expect(await failureOf(gateway.generate({ ...request, tools: [LOOKUP] }, context))).toMatchObject({ code: MalformedOutput })
    expect(ended()).toMatchObject([{ failure: { code: MalformedOutput }, model: { usage: USAGE } }])
    expect(tool.turns()).toHaveLength(1)
  })

  test("a fence around the whole answer is taken off", async () => {
    const { gateway } = setUp(driver, [{ pieces: ["```json\n", JSON.stringify({ type: "output", output: ANSWER }), "\n```"] }])
    expect(await gateway.generate(request, execution().context)).toMatchObject({ output: ANSWER })
  })

  test("streams each piece while the answer is still written", async () => {
    const { text, tool } = setUp(driver, [{ pieces: ["Yes", ", it is", "."], fault: "slow" }])
    const { context, started } = execution()
    const pieces: { piece: string; at: number }[] = []
    const result = await text.stream({ instructions: "Answer in short", messages: request.messages, maxOutputTokens: 100 }, context, piece => void pieces.push({ piece, at: performance.now() }))
    expect(pieces.map(({ piece }) => piece)).toEqual(["Yes", ", it is", "."])
    expect(pieces[2]!.at - pieces[0]!.at).toBeGreaterThan(300)
    expect(result).toEqual({ text: "Yes, it is.", usage: USAGE, trace: { runId: context.runId, sequence: 1 } })
    expect(started()).toMatchObject([{ operation: "model.stream" }])
    // Without the form that a structured answer needs.
    expect(tool.turns()[0]!.instructions).not.toContain("JSON")
  })

  test("a stream that breaks off keeps what was read and is not asked again", async () => {
    const { text, tool } = setUp(driver, [{ pieces: ["Yes"], fault: "cut" }, { pieces: ["Another"] }])
    const { context, ended } = execution()
    const pieces: string[] = []
    expect(await failureOf(text.stream({ instructions: "Answer", messages: request.messages, maxOutputTokens: 100 }, context, piece => void pieces.push(piece)))).toMatchObject({ code: Unavailable })
    expect(pieces).toEqual(["Yes"])
    expect(tool.turns()).toHaveLength(1)
    expect(ended()).toMatchObject([{ failure: { code: Unavailable }, model: { usage: null } }])
  })

  test.each([
    ["crash", Unavailable],
    ["cut", Unavailable],
    ["malformed", Unavailable],
    ["array", Unavailable],
    ["cut_line", Unavailable],
    ["long_line", Unavailable],
    ["flood", Unavailable],
    ["noise", Unavailable],
    ["unavailable", Unavailable],
    ["quota", Unavailable],
    ["other_model", Misconfigured],
  ])("%s ends the call once, without a repetition or a word of the tool", async (fault, code) => {
    const { gateway, tool } = setUp(driver, [outputTurn(ANSWER, { fault }), outputTurn(ANSWER)])
    const { context, trace, ended } = execution()
    const error = await failureOf(gateway.generate(request, context))
    expect(error).toMatchObject({ code })
    expect(tool.turns()).toHaveLength(1)
    expect(ended()).toHaveLength(1)
    expect(Bun.inspect(error) + JSON.stringify(trace.events)).not.toMatch(/SECRET|plain words|\/tmp\//)
    expect(leftOver(tool)).toEqual([])
  })

  test("a tool that does more than answer is ended, and a second request is a call of the run", async () => {
    for (const fault of ["own_tools", "tool"]) {
      const { gateway, tool } = setUp(driver, [outputTurn(ANSWER, { fault })])
      expect(await failureOf(gateway.generate(request, execution().context))).toBeInstanceOf(OperationError)
      expect(isAlive(tool.turns()[0]!.pid)).toBe(false)
    }
    if (driver === "antigravity") return
    const { gateway } = setUp(driver, [outputTurn(ANSWER, { fault: "second_request" })])
    const { context, started, ended } = execution()
    expect(await failureOf(gateway.generate(request, context))).toMatchObject({ code: Unavailable, message: "The command-line tool asked its model a second time" })
    expect(started()).toHaveLength(2)
    expect(ended()[1]).toMatchObject({ failure: { code: Unavailable }, model: { usage: null } })
    expect(context.allowance.remaining().modelCalls).toBe(5)
  })

  test("a second end changes nothing, and usage that is not reported stays unknown", async () => {
    const { gateway } = setUp(driver, [outputTurn(ANSWER, { fault: "two_ends" }), outputTurn(ANSWER, { usage: null })])
    const { context, ended } = execution()
    expect(await gateway.generate(request, context)).toMatchObject({ output: ANSWER, usage: USAGE })
    expect(await gateway.generate(request, context)).toMatchObject({ output: ANSWER, usage: null })
    expect(ended()).toHaveLength(2)
  })

  test("a longer answer than asked for is refused", async () => {
    const turn = driver === "claude-code" ? outputTurn(ANSWER, { finish: "truncated" }) : outputTurn(ANSWER, { usage: { input: 1, cached: 0, output: 101, reasoning: 0 } })
    const { gateway, tool } = setUp(driver, [turn])
    expect(await failureOf(gateway.generate(request, execution().context))).toMatchObject({ code: TruncatedOutput })
    if (driver === "claude-code") expect(tool.turns()[0]!.maxOutputTokens).toBe(100)
  })

  test("a stop ends the tool with everything that it started", async () => {
    const stop = new AbortController()
    const { gateway, tool } = setUp(driver, [outputTurn(ANSWER, { fault: "offspring" })])
    const { context, ended } = execution({ signal: stop.signal })
    const work = failureOf(gateway.generate(request, context))
    const offspring = () => tool.log().find(({ kind }) => kind === "offspring")
    while (!offspring()) await Bun.sleep(20)
    const { pid, child } = offspring()!
    expect([isAlive(pid), isAlive(child!)]).toEqual([true, true])
    stop.abort(new OperationError(Cancelled, "Somebody stopped it"))
    expect(await work).toMatchObject({ code: Cancelled, message: "Somebody stopped it" })
    await Bun.sleep(50)
    expect([isAlive(pid), isAlive(child!)]).toEqual([false, false])
    expect(ended()).toMatchObject([{ failure: { code: Cancelled }, model: { usage: null } }])
    expect(leftOver(tool)).toEqual([])
  })

  test("a tool that never answers meets its own limit, also without a deadline of the run", async () => {
    const { gateway, tool } = setUp(driver, [outputTurn(ANSWER, { fault: "hang" })], { limits: { runtimeMs: 1_500 } })
    expect(await failureOf(gateway.generate(request, execution().context))).toMatchObject({ code: Timeout })
    expect(isAlive(tool.turns()[0]!.pid)).toBe(false)
  })

  test.each([
    ["no login", { tool: { login: "none" as const } }, /not signed in/],
    ["a login that bills an API key", { tool: { login: "api_key" as const } }, /billed/],
    ["another version", { tool: { version: "0.0.1" } }, /Only version/],
    ["a workspace with several members", { isSingleUser: false }, /more than one active member/],
  ])("%s refuses the call before it is made", async (what, options, message) => {
    // Antigravity does not say how it is signed in, which is one more reason why it is refused.
    if (driver === "antigravity" && what.includes("login")) return
    const { gateway, tool, cli, profile } = setUp(driver, [outputTurn(ANSWER)], options)
    const { context, started } = execution()
    const error = await failureOf(gateway.generate(request, context))
    expect(error).toMatchObject({ code: Misconfigured, profile: { profile: "tool", provider: driver, model: "model-1" } })
    expect(error!.message).toMatch(message)
    expect(await cli.problemOf(profile)).toBe(error!.message)
    expect(tool.turns()).toEqual([])
    expect(started()).toEqual([])
    expect(context.allowance.remaining().modelCalls).toBe(7)
  })

  test("a pause, a spent budget and a request that is too large start no turn", async () => {
    const paused = setUp(driver, [outputTurn(ANSWER)], { gate: { check: async () => {}, issue: async () => Promise.reject(paidCallsPaused()) } })
    expect(await failureOf(paused.gateway.generate(request, execution().context))).toMatchObject({ code: Paused })
    const spent = setUp(driver, [outputTurn(ANSWER)])
    expect(await failureOf(spent.gateway.generate(request, execution({ budget: { maxTokens: 1, maxModelCalls: 0, timeoutMs: 1_000 } }).context))).toMatchObject({ code: BudgetExhausted })
    const large = setUp(driver, [outputTurn(ANSWER)], { maxRequestBytes: 1_024 })
    expect(await failureOf(large.gateway.generate({ ...request, instructions: "x".repeat(1_000) }, execution().context))).toMatchObject({ code: InvalidInput })
    for (const { tool } of [paused, spent, large]) expect(tool.turns()).toEqual([])
  })

  test("several calls at once stay apart and within the limit of the process", async () => {
    const { gateway, tool } = setUp(driver, Array.from({ length: 3 }, () => outputTurn(ANSWER, { fault: "slow" })), { concurrentCalls: 2 })
    const results = await Promise.all([1, 2, 3].map(index => gateway.generate({ ...request, messages: [{ role: "user", content: `Question ${index}` }] }, execution().context)))
    expect(results).toMatchObject(Array(3).fill({ output: ANSWER, usage: USAGE }))
    expect(tool.turns().map(({ prompt }) => prompt).toSorted()).toEqual(["Question 1", "Question 2", "Question 3"])
    expect(new Set(tool.turns().map(({ cwd }) => cwd)).size).toBe(3)
  })
})

describe("claude-code", () => {
  test("starts without tools, settings or a session, and with one request at most", async () => {
    const { gateway, tool } = setUp("claude-code", [outputTurn(ANSWER)])
    await gateway.generate(request, execution().context)
    const { args, env } = tool.turns()[0]!
    const valueOf = (name: string) => args[args.indexOf(name) + 1]
    expect({ tools: valueOf("--tools"), sources: valueOf("--setting-sources"), turns: valueOf("--max-turns"), budget: valueOf("--max-budget-usd") }).toEqual({ tools: "", sources: "", turns: "1", budget: "0.000001" })
    for (const flag of ["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) expect(args).toContain(flag)
    expect(env).toMatchObject({ CLAUDE_CODE_MAX_RETRIES: "0", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CONFIG_DIR: tool.installation.home })
  })

  test.each([
    ["signed_out", /Sign it in again/],
    ["api_billing", /bill an API key/],
    ["overage", /pays extra/],
  ])("%s during a call is something that the operator has to correct", async (fault, message) => {
    const { gateway } = setUp("claude-code", [outputTurn(ANSWER, { fault })])
    const error = await failureOf(gateway.generate(request, execution().context))
    expect(error).toMatchObject({ code: Misconfigured })
    expect(error!.message).toMatch(message)
  })

  test("a refusal is told, and parts after the end are no answer", async () => {
    const { gateway } = setUp("claude-code", [outputTurn(ANSWER, { finish: "refused" }), outputTurn(ANSWER, { fault: "interleaved" })])
    expect(await failureOf(gateway.generate(request, execution().context))).toMatchObject({ code: Refused })
    expect(await failureOf(gateway.generate(request, execution().context))).toMatchObject({ code: Unavailable })
  })
})

test("a new server removes what a killed one left, and nothing that may be in use", async () => {
  const [old, recent] = ["old", "recent"].map(name => mkdtempSync(join(tmpdir(), `beliefloop-cli-${name}-`)))
  utimesSync(old!, 0, 0)
  const { gateway } = setUp("claude-code", [outputTurn(ANSWER)])
  await gateway.generate(request, execution().context)
  expect([existsSync(old!), existsSync(recent!)]).toEqual([false, true])
  rmSync(recent!, { recursive: true })
})

test("codex gets a catalog without its tools, no environment and every feature turned off", async () => {
  const { gateway, tool } = setUp("codex", [outputTurn(ANSWER), outputTurn(ANSWER, { fault: "permission" })])
  await gateway.generate(request, execution().context)
  const { args, thread, catalog } = tool.turns()[0]!
  expect(thread).toMatchObject({ ephemeral: true, approvalPolicy: "never", sandbox: "read-only", environments: [] })
  expect(catalog.models).toMatchObject([{ slug: "model-1", apply_patch_tool_type: null, supports_search_tool: false, shell_type: "disabled" }])
  expect(args).toContain("features.shell_tool=false")
  expect(args.join(" ")).not.toMatch(/old_one|undo/)
  expect(await failureOf(gateway.generate(request, execution().context))).toMatchObject({ code: Unavailable, message: "The command-line tool tried to do more than answer" })
})
