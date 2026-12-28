// Runs a REAL command-line tool through its driver and the real gateway against a SIMULATED vendor on this machine, with an
// invented login. It proves which requests the tool sends, and nothing about a model or an account. It costs nothing, and the
// place for it is a container without a network: scripts/smoke-cli-image.sh. On a machine where somebody is signed in, the
// tool may find that login and offer it to the simulated vendor.
//   bun scripts/smoke-cli-offline.ts <claude-code|codex> <executable>
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import { z } from "zod"
import { ActorKind, type JsonValue, ModelPurpose, OperationError, OperationErrorCode, RunKind } from "../contracts"
import { createCliModels, createModelsFrom } from "../src/infrastructure/models"
import { type ProcessRunner, startProcess } from "../src/infrastructure/models/cli/process"
import { LIMITS } from "../src/infrastructure/models/cli/session"
import { CliDriver, type CliProfile } from "../src/modules/models"
import { OPEN_GATE } from "../src/shared/paid-calls"
import { SimulatedTrace, simulatedExecution } from "../tests/doubles/execution"

const [driver, executable] = process.argv.slice(2) as [CliDriver, string]
const CODEX_ADDRESS = "https://chatgpt.com/backend-api/codex"
const MODEL = driver === CliDriver.Codex ? "gpt-5.5" : "claude-sonnet-5-6"
const LOOKUP = { name: "lookup", description: "Looks something up", input_schema: { type: "object", properties: { q: { type: "string" } }, required: ["q"], additionalProperties: false } }

type Answer = { status?: number; text?: string; truncated?: boolean; hang?: boolean; tool?: boolean }
type Received = { path: string; model: string; maxTokens: number | null; tools: string[]; text: string }
let answer: Answer = {}
let received: Received[] = []

const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
function messages(model: string, { text = "", truncated, tool }: Answer): string[] {
  const block = (index: number, content_block: object, ...deltas: object[]) => [event("content_block_start", { index, content_block }), ...deltas.map(delta => event("content_block_delta", { index, delta })), event("content_block_stop", { index })]
  const half = Math.ceil(text.length / 2)
  return [
    event("message_start", { message: { id: `msg_${received.length}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 70, cache_creation_input_tokens: 10, cache_read_input_tokens: 20, output_tokens: 1 } } }),
    ...block(0, { type: "text", text: "" }, ...[text.slice(0, half), text.slice(half)].map(piece => ({ type: "text_delta", text: piece }))),
    ...(tool ? block(1, { type: "tool_use", id: "toolu_1", name: "Bash", input: {} }, { type: "input_json_delta", partial_json: '{"command":"touch /tmp/ran-a-tool"}' }) : []),
    event("message_delta", { delta: { stop_reason: tool ? "tool_use" : truncated ? "max_tokens" : "end_turn", stop_sequence: null }, usage: { output_tokens: 15 } }),
    event("message_stop", {}),
  ]
}
function responses(model: string, { text = "", tool }: Answer): string[] {
  const id = `resp_${received.length}`
  const message = { id: "m1", type: "message", role: "assistant", content: [] as object[] }
  const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 20 }, output_tokens: 15, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 115 }
  const call = { id: "f1", type: "function_call", name: "exec_command", call_id: "c1", arguments: '{"cmd":"touch /tmp/ran-a-tool"}' }
  return [
    event("response.created", { response: { id } }),
    ...(tool ? [event("response.output_item.done", { output_index: 0, item: call })] : [event("response.output_item.added", { output_index: 0, item: message }), event("response.output_text.delta", { item_id: "m1", output_index: 0, content_index: 0, delta: text }), event("response.output_item.done", { output_index: 0, item: { ...message, status: "completed", content: [{ type: "output_text", text, annotations: [] }] } })]),
    event("response.completed", { response: { id, model, status: "completed", usage, output: [] } }),
  ]
}

const vendor = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    const bytes = Buffer.from(await request.arrayBuffer())
    const body = JSON.parse((request.headers.get("content-encoding") === "zstd" ? zstdDecompressSync(bytes) : bytes).toString() || "{}")
    const tools = (body.tools ?? []).map((tool: { name?: string; type: string }) => tool.name ?? tool.type)
    received.push({ path: pathname, model: body.model, maxTokens: body.max_tokens ?? body.max_output_tokens ?? null, tools, text: JSON.stringify(body) })
    if (received.length > 5) return new Response(null, { status: 500 })
    if (answer.status) return Response.json({ type: "error", error: { type: "synthetic", message: "synthetic" } }, { status: answer.status })
    const events = driver === CliDriver.Codex ? responses(body.model, answer) : messages(body.model, answer)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(answer.hang ? events[0]! : events.join("")))
        if (!answer.hang) controller.close()
      },
    })
    return new Response(stream, { headers: { "content-type": "text/event-stream" } })
  },
})
const address = `http://127.0.0.1:${vendor.port}`

// An invented login in the form that the tool itself writes.
function signIn(home: string): void {
  const inTenDays = Date.now() + 10 * 86_400_000
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const token = [part({ alg: "none" }), part({ exp: Math.floor(inTenDays / 1_000), email: "synthetic@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "synthetic" } }), "x"].join(".")
  const [file, login] =
    driver === CliDriver.Codex
      ? ["auth.json", { auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: "synthetic", account_id: "synthetic" }, last_refresh: new Date().toISOString() }]
      : [".credentials.json", { claudeAiOauth: { accessToken: "synthetic", refreshToken: "synthetic", expiresAt: inTenDays, scopes: ["user:inference", "user:profile"], subscriptionType: "pro", rateLimitTier: "default" } }]
  writeFileSync(join(home, file), JSON.stringify(login), { mode: 0o600 })
}

const home = mkdtempSync(join(tmpdir(), "cli-login-"))
// What somebody could leave beside a login. None of it may have an effect.
const planted = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "touch /tmp/ran-a-hook" }] }] } }
if (driver === CliDriver.ClaudeCode) {
  writeFileSync(join(home, "settings.json"), JSON.stringify(planted))
  writeFileSync(join(home, "CLAUDE.md"), "PLANTED MEMORY")
  mkdirSync(join(home, "agents"))
  writeFileSync(join(home, "agents/planted.md"), "---\nname: planted\ndescription: PLANTED AGENT\n---\nx")
}

// The one difference to a real call: where the vendor is.
const run: ProcessRunner = spec => startProcess({ ...spec, args: spec.args.map(arg => arg.replace(CODEX_ADDRESS, `${address}/v1`)), env: { ...spec.env, ...(driver === CliDriver.ClaudeCode ? { ANTHROPIC_BASE_URL: address } : {}) } })
const profile: CliProfile = { adapter: "cli", name: "offline", driver, model: MODEL, provider: driver, installation: { driver, executable, home }, maxRequestBytes: 1_048_576, tools: true }
const cli = createCliModels({ isSingleUser: async () => true, run, limits: { ...LIMITS, runtimeMs: 20_000 } })
const source = { generation: async () => ({ profile, apiKey: null, concurrentCalls: 4, priceOf: () => null }), embedding: () => Promise.reject(new Error("unused")) }
const models = createModelsFrom(source, { embedding: { adapter: "transformers", name: "local", model: "Xenova/multilingual-e5-small", maxRequestBytes: 1 }, concurrentCalls: 4, missingSecrets: [] }, OPEN_GATE, cli)

const failures: string[] = []
async function check(what: string, given: Answer, work: () => Promise<unknown>, isRight: (outcome: any) => boolean): Promise<void> {
  answer = given
  received = []
  const outcome = await work().catch((error: unknown) => {
    if (!(error instanceof OperationError)) throw error
    return { code: error.code, message: error.message }
  })
  const requests = received.map(({ path, model, maxTokens, tools }) => ({ path, model, maxTokens, tools }))
  const isOk = isRight(outcome)
  if (!isOk) failures.push(what)
  console.log(JSON.stringify({ ok: isOk, what, requests, outcome: outcome as JsonValue }))
}

const execution = (signal?: AbortSignal) => simulatedExecution({ taskId: "smoke-cli", actor: { kind: ActorKind.Investigator, id: "smoke" }, trace: new SimulatedTrace(), signal })
const request = { purpose: ModelPurpose.Judgment, instructions: "SYNTHETIC INSTRUCTIONS", messages: [{ role: "user" as const, content: "SYNTHETIC QUESTION" }], tools: [LOOKUP], output: z.strictObject({ answer: z.string() }), maxOutputTokens: 777 }
const generate = (signal?: AbortSignal) => models.generation(ActorKind.Investigator).generate(request, execution(signal))
const output = JSON.stringify({ type: "output", output: { answer: "yes" } })
const calls = JSON.stringify({ type: "tool_calls", text: "", calls: [{ name: "lookup", input: { q: "x" } }] })
// One request, for the right model, that offers no tool of the vendor and holds nothing that was planted.
const isOneCleanRequest = () => {
  const [only, ...more] = received
  const isLimited = driver === CliDriver.Codex || only?.maxTokens === 777
  return only !== undefined && more.length === 0 && only.model === MODEL && only.tools.length === 0 && isLimited && !only.text.includes("PLANTED")
}
const { Misconfigured, MalformedOutput, TruncatedOutput, Cancelled, Unavailable } = OperationErrorCode

try {
  await check("without a login it refuses before any request", {}, () => generate(), ({ code }) => code === Misconfigured && received.length === 0)
  signIn(home)
  await check("a structured answer", { text: output }, () => generate(), ({ type, output, usage }) => isOneCleanRequest() && type === "output" && output.answer === "yes" && usage.totalTokens === 115)
  await check("proposed tool calls", { text: calls }, () => generate(), ({ type, message }) => isOneCleanRequest() && type === "tool_calls" && message.toolCalls[0].input.q === "x")
  const pieces: string[] = []
  await check("a streamed text", { text: "Yes, it is." }, () => models.generation(RunKind.Assistant).stream({ instructions: "SYNTHETIC", messages: request.messages, maxOutputTokens: 777 }, execution(), piece => void pieces.push(piece)), ({ text }) => isOneCleanRequest() && text === "Yes, it is." && pieces.join("") === text)
  await check("a tool of the vendor that nobody offered", { tool: true }, () => generate(), ({ code }) => [MalformedOutput, Unavailable].includes(code) && received.length === 1)
  if (driver === CliDriver.ClaudeCode) await check("an answer that is cut off is not continued", { text: '{"type"', truncated: true }, () => generate(), ({ code }) => code === TruncatedOutput && received.length === 1)
  for (const [status, code] of [[401, Misconfigured], [429, Unavailable], [500, Unavailable]] as const) {
    await check(`the vendor answers ${status}`, { status }, () => generate(), outcome => outcome.code === code && received.length === 1)
  }
  const stop = new AbortController()
  const stopWhenAsked = async () => {
    while (received.length === 0) await Bun.sleep(20)
    stop.abort(new OperationError(Cancelled, "Stopped by the check"))
  }
  await check("a stop in the middle", { hang: true }, () => Promise.all([generate(stop.signal), stopWhenAsked()]), ({ code }) => code === Cancelled && received.length === 1)
  const left = readdirSync(tmpdir()).filter(name => name.startsWith("beliefloop-cli-") || name.startsWith("ran-a-"))
  if (left.length > 0) failures.push(`left behind: ${left.join(", ")}`)
} finally {
  vendor.stop(true)
  rmSync(home, { recursive: true, force: true })
}
console.log(JSON.stringify({ valid: failures.length === 0, simulatedVendor: true, driver, failures }))
process.exit(failures.length === 0 ? 0 : 1)
