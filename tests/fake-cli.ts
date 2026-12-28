// SIMULATED vendor tool. It speaks the line protocol of one of the three command-line tools, as the real ones were seen to
// speak it at a local fake (docs/cli-models.md), and asks nobody. tests/cli-harness.ts installs it as an executable and writes
// what it should do into the directory of its login, because it gets no other input than a real tool gets.
import { spawn } from "node:child_process"
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import type { FakeTool, FakeTurn } from "./cli-harness"

const args = process.argv.slice(2)
const home = process.env.HOME!
const tool: FakeTool = JSON.parse(readFileSync(join(home, "fake.json"), "utf8"))
const { driver, login = "subscription", version } = tool
const record = (entry: object) => appendFileSync(join(home, "log.jsonl"), `${JSON.stringify({ pid: process.pid, args, cwd: process.cwd(), env: process.env, ...entry })}\n`)
const print = (text: string) => void writeSync(1, text)
const say = (frame: object) => print(`${JSON.stringify(frame)}\n`)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const leave = (code: number): never => process.exit(code)
const forever = () => pause(60_000)

function nextTurn(): FakeTurn {
  for (let index = 0; index < tool.turns.length; index += 1) {
    try {
      closeSync(openSync(join(home, `taken-${index}`), "wx"))
      return tool.turns[index]!
    } catch {
      // Another process has it.
    }
  }
  return { pieces: ["no turn is left"] }
}

// What goes wrong in the same way for every tool. Returns whether the turn goes on.
async function misbehave({ fault }: FakeTurn): Promise<void> {
  if (fault === "hang") await forever()
  if (fault === "crash") leave(9)
  if (fault === "malformed") print("Warning: something in plain words\n")
  if (fault === "array") print("[1]\n")
  if (fault === "cut_line") {
    print('{"type":"stre')
    leave(0)
  }
  if (fault === "long_line") print(`{"text":"${"x".repeat(200_000)}"}\n`)
  if (fault === "flood") for (let line = 0; line < 100; line += 1) say({ type: "unknown", text: "x".repeat(20_000) })
  if (fault === "noise") for (let line = 0; line < 100; line += 1) writeSync(2, "SECRET".repeat(4_000))
  if (fault === "offspring") {
    const child = spawn("/bin/sh", ["-c", "sleep 60"], { stdio: "ignore" })
    record({ kind: "offspring", child: child.pid })
    await forever()
  }
}

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const readLine = async () => {
  const { value, done } = await lines.next()
  return done ? null : JSON.parse(value)
}
const DEFAULT_USAGE = { input: 100, cached: 20, output: 15, reasoning: 5 }

async function claude() {
  if (args[0] === "--version") return print(`${version ?? "2.1.358"} (Claude Code)\n`)
  if (args[0] === "auth") {
    record({ kind: "command" })
    const kinds = { subscription: { loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" }, api_key: { loggedIn: true, authMethod: "api_key" }, none: { loggedIn: false, authMethod: "none" } }
    return say({ ...kinds[login], apiProvider: "firstParty" })
  }
  const message = await readLine()
  const turn = nextTurn()
  const model = args[args.indexOf("--model") + 1]!
  record({ kind: "turn", prompt: message.message.content, instructions: readFileSync(args[args.indexOf("--system-prompt-file") + 1]!, "utf8"), maxOutputTokens: Number(process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS), model })
  const { fault, pieces = [], finish = "complete" } = turn
  const usage = turn.usage === undefined ? DEFAULT_USAGE : turn.usage
  const event = (event: object) => say({ type: "stream_event", event })
  const retry = (error_status: number) => say({ type: "system", subtype: "api_retry", error_status, retry_delay_ms: 270 })
  say({
    type: "system",
    subtype: "init",
    tools: fault === "own_tools" ? ["Bash"] : [],
    mcp_servers: [],
    plugins: [{ path: "builtin" }],
    model,
    apiKeySource: fault === "api_billing" ? "ANTHROPIC_API_KEY" : "none",
    claude_code_version: "2.1.358",
  })
  await misbehave(turn)
  if (fault === "signed_out" || fault === "quota" || fault === "unavailable") {
    retry({ signed_out: 401, quota: 429, unavailable: 529 }[fault])
    return forever()
  }
  say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: fault === "overage" } })
  const start = () => event({ type: "message_start", message: { model: fault === "other_model" ? "claude-other-1" : model, usage: usage && { input_tokens: usage.input - usage.cached, cache_read_input_tokens: usage.cached, output_tokens: 1 } } })
  start()
  event({ type: "content_block_start", content_block: { type: "text" } })
  if (fault === "tool") event({ type: "content_block_start", content_block: { type: "tool_use" } })
  for (const text of pieces) {
    event({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "private" } })
    event({ type: "content_block_delta", delta: { type: "text_delta", text } })
    if (fault === "slow") await pause(200)
  }
  if (fault === "cut") return leave(0)
  event({ type: "message_delta", delta: { stop_reason: { complete: "end_turn", truncated: "max_tokens", refused: "refusal" }[finish] }, usage: usage && { output_tokens: usage.output, output_tokens_details: { thinking_tokens: usage.reasoning } } })
  event({ type: "message_stop" })
  if (fault === "second_request") {
    start()
    return forever()
  }
  if (fault === "interleaved") event({ type: "content_block_delta", delta: { type: "text_delta", text: "late" } })
  for (let end = 0; end < (fault === "two_ends" ? 2 : 1); end += 1) say({ type: "result", subtype: "error_max_budget_usd", is_error: true, usage: { input_tokens: 0, output_tokens: 0 } })
}

async function codex() {
  if (args[0] === "--version") return print(`codex-cli ${version ?? "0.180.0"}\n`)
  if (args[0] === "login") {
    record({ kind: "command" })
    writeSync(2, { subscription: "Logged in using ChatGPT\n", api_key: "API key configured - ***\n", none: "Not logged in\n" }[login])
    return leave(login === "none" ? 1 : 0)
  }
  if (args[0] === "features") return print("shell_tool   stable   true\nold_one   removed   true\nundo   stable   false\n")
  if (args[0] === "debug") return say({ models: [{ slug: "model-1", shell_type: "unified_exec", apply_patch_tool_type: "freeform", supports_search_tool: true }] })
  const { fault, ...turn } = nextTurn()
  const { pieces = [] } = turn
  const usage = turn.usage === undefined ? DEFAULT_USAGE : turn.usage
  let thread: any = null
  for (let request = await readLine(); request !== null; request = await readLine()) {
    const { id, method, params } = request
    if (method === "initialize") say({ id, result: {} })
    if (method === "thread/start") {
      thread = params
      say({ method: "thread/started", params: {} })
      say({ id, result: { thread: { id: "thread-1" }, model: params.model } })
    }
    if (method !== "turn/start") continue
    const catalog = JSON.parse(args.find(arg => arg.startsWith("model_catalog_json="))!.split("=")[1]!)
    record({ kind: "turn", prompt: params.input[0].text, instructions: thread.baseInstructions, model: thread.model, thread, catalog: JSON.parse(readFileSync(catalog, "utf8")) })
    say({ id, result: { turn: {} } })
    const notify = (method: string, params: object) => say({ method, params })
    const end = (status: string, info?: string) => notify("turn/completed", { turn: { status, error: info ? { codexErrorInfo: info } : null } })
    notify("item/completed", { item: { type: "userMessage" } })
    await misbehave({ ...turn, fault })
    if (fault === "signed_out" || fault === "quota" || fault === "unavailable") {
      end("failed", { signed_out: "unauthorized", quota: "usageLimitExceeded", unavailable: "serverOverloaded" }[fault])
      continue
    }
    if (fault === "other_model") notify("model/rerouted", { toModel: "model-2" })
    if (fault === "own_tools" || fault === "tool") notify("item/started", { item: { type: "commandExecution" } })
    if (fault === "permission") say({ id: 99, method: "item/commandExecution/requestApproval", params: {} })
    notify("item/started", { item: { type: "agentMessage" } })
    for (const delta of pieces) {
      notify("item/agentMessage/delta", { delta })
      if (fault === "slow") await pause(200)
    }
    if (fault === "cut") return leave(0)
    const count = usage && { totalTokens: usage.input + usage.output, inputTokens: usage.input, cachedInputTokens: usage.cached, outputTokens: usage.output, reasoningOutputTokens: usage.reasoning }
    if (count) notify("thread/tokenUsage/updated", { tokenUsage: { last: count, total: fault === "second_request" ? { ...count, totalTokens: 2 * count.totalTokens, inputTokens: 2 * count.inputTokens, outputTokens: 2 * count.outputTokens } : count } })
    end(count ? "failed" : "completed", count ? "sessionBudgetExceeded" : undefined)
    if (fault === "two_ends") end("completed")
  }
}

async function antigravity() {
  if (args[0] === "--version") return print(`${version ?? "1.6.4"}\n`)
  const message = await readLine()
  const turn = nextTurn()
  const { fault, pieces = [] } = turn
  const usage = turn.usage === undefined ? DEFAULT_USAGE : turn.usage
  const agent = args[args.indexOf("--agent") + 1]!
  const model = args[args.indexOf("--model") + 1]!
  const file = join(process.cwd(), `.agents/agents/${agent}.md`)
  record({ kind: "turn", prompt: message.message.content, instructions: existsSync(file) ? readFileSync(file, "utf8") : null, model })
  const step = (step_index: number, step_type: string, more: object = {}) => say({ event: "step_update", step_update: { step_index, step_type, state: "ACTIVE", ...more } })
  const end = (status: string) => say({ event: "result", result: { status } })
  say({ event: "init", init: { agent: fault === "own_tools" ? "default" : agent, model: fault === "other_model" ? "model-2" : model } })
  step(0, "user_input")
  await misbehave(turn)
  if (fault === "signed_out" || fault === "quota" || fault === "unavailable") return end("ERROR")
  if (fault === "tool") step(1, "tool", { tool_name: "run_command" })
  for (const text_delta of pieces) {
    step(1, "agent_response", { text_delta })
    if (fault === "slow") await pause(200)
  }
  if (fault === "cut") return leave(0)
  step(1, "agent_response", usage ? { usage: { input_tokens: usage.input, output_tokens: usage.output, thinking_tokens: usage.reasoning, cache_read_tokens: usage.cached } } : {})
  if (fault === "second_request") step(2, "checkpoint", { usage: { input_tokens: 10, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0 } })
  end("SUCCESS")
  if (fault === "two_ends") end("SUCCESS")
}

await { "claude-code": claude, codex, antigravity }[driver]()
process.exit(0)
