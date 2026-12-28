import { z } from "zod"
import { type ModelUsage, OperationError, OperationErrorCode } from "../../../../contracts"
import { CliDriver } from "../../../modules/models"
import { type Driver, Finish, type TurnEnd } from "./driver"
import { broken, parsed, type Workspace } from "./session"

const { Misconfigured, Unavailable, MalformedOutput } = OperationErrorCode
const misconfigured = (message: string) => new OperationError(Misconfigured, message)

// What each option is for. All of them are documented by the vendor. The effect of the starred ones was seen at the requests
// that the tool sent to a local fake: see docs/cli-models.md
const ARGUMENTS = [
  "--print",
  ...["--input-format", "stream-json"],
  ...["--output-format", "stream-json"],
  ...["--verbose", "--include-partial-messages"],
  // * No tool of its own, no MCP server, and nothing from a settings file, a memory file, a skill, an agent or a hook.
  ...["--tools", ""],
  "--strict-mcp-config",
  ...["--setting-sources", ""],
  "--disable-slash-commands",
  "--no-chrome",
  ...["--permission-mode", "dontAsk"],
  "--no-session-persistence",
  // * One request to the model. Turns alone do not limit it: after a cut-off answer the tool asks three more times in the same
  // turn. This budget is spent by the first answer, and the tool looks at it before each request.
  ...["--max-turns", "1"],
  ...["--max-budget-usd", "0.000001"],
]

const Tokens = z.int().nonnegative()
const Usage = z.object({
  input_tokens: Tokens,
  cache_creation_input_tokens: Tokens.nullish(),
  cache_read_input_tokens: Tokens.nullish(),
  output_tokens: Tokens,
  output_tokens_details: z.object({ thinking_tokens: Tokens.nullish() }).nullish(),
})
const Init = z.object({
  tools: z.array(z.unknown()),
  mcp_servers: z.array(z.unknown()),
  plugins: z.array(z.object({ path: z.string() })).default([]),
  model: z.string(),
  apiKeySource: z.string(),
  claude_code_version: z.string(),
})
const RateLimit = z.object({ rate_limit_info: z.object({ status: z.string(), isUsingOverage: z.boolean().nullish() }) })
const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message_start"), message: z.object({ model: z.string(), usage: z.unknown() }) }),
  z.object({ type: z.literal("content_block_start"), content_block: z.object({ type: z.string() }) }),
  z.object({ type: z.literal("content_block_delta"), delta: z.object({ type: z.string(), text: z.string().optional() }) }),
  z.object({ type: z.literal("message_delta"), delta: z.object({ stop_reason: z.string().nullish() }), usage: z.record(z.string(), z.unknown()).nullish() }),
  z.object({ type: z.literal("message_stop") }),
])
const Status = z.object({ loggedIn: z.boolean(), authMethod: z.string(), apiProvider: z.string(), subscriptionType: z.string().nullish() })

const STOPS: Readonly<Record<string, Finish>> = { end_turn: Finish.Complete, stop_sequence: Finish.Complete, max_tokens: Finish.Truncated, refusal: Finish.Refused }
const CONTENT = new Set(["text", "thinking", "redacted_thinking"])

// The model may add its date to the name that was asked for.
const isSameModel = (asked: string, answered: string) => answered === asked || new RegExp(`^${RegExp.escape(asked)}-\\d{8}$`).test(answered)

function readUsage(started: unknown, ended: unknown): ModelUsage | null {
  const merged = Usage.safeParse({ ...(started as object), ...Object.fromEntries(Object.entries((ended as object) ?? {}).filter(([, value]) => value !== null)) })
  if (!merged.success) return null
  const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens, output_tokens_details } = merged.data
  const cached = cache_read_input_tokens ?? null
  const inputTokens = input_tokens + (cache_creation_input_tokens ?? 0) + (cached ?? 0)
  const thinking = output_tokens_details?.thinking_tokens ?? null
  // A part that is larger than the whole says nothing.
  const reasoningTokens = thinking !== null && thinking <= output_tokens ? thinking : null
  return { inputTokens, cachedInputTokens: cached, outputTokens: output_tokens, reasoningTokens, totalTokens: inputTokens + output_tokens }
}

function refusalOf(status: unknown): OperationError {
  if (status === 401 || status === 403) return misconfigured("Claude Code is not signed in any more. Sign it in again")
  if (status === 404) return misconfigured("The account of Claude Code does not have this model")
  if (status === 429) return new OperationError(Unavailable, "The limit of the Claude Code account is used up for now")
  return new OperationError(Unavailable, "The provider of Claude Code did not answer the request")
}

export const claudeCode: Driver = {
  name: CliDriver.ClaudeCode,
  versions: ["2.1.358"],
  account: { login: ["auth", "login", "--claudeai"], status: ["auth", "status", "--text"], logout: ["auth", "logout"] },

  environment: home => ({
    HOME: home,
    CLAUDE_CONFIG_DIR: home,
    // * No request besides the one for the answer, and none a second time.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
    DISABLE_COMPACT: "1",
    DISABLE_AUTOUPDATER: "1",
  }),

  async version(workspace) {
    const { code, output } = await workspace.command(["--version"])
    return code === 0 ? (/^(\d+\.\d+\.\d+)\b/.exec(output.trim())?.[1] ?? null) : null
  },

  // The tool looks for a login in several places, and an environment variable or a file of the host can win. Only the kind that
  // a person gets by signing in with a subscription passes.
  async loginProblem(workspace) {
    const { output } = await workspace.command(["auth", "status", "--json"])
    const status = Status.safeParse(parsed(output))
    if (!status.success) return "Claude Code does not say how it is signed in"
    const { loggedIn, authMethod, apiProvider, subscriptionType } = status.data
    if (!loggedIn) return "Claude Code is not signed in"
    if (authMethod !== "claude.ai" || apiProvider !== "firstParty" || !subscriptionType) return "Claude Code is not signed in with a subscription, so its calls could be billed in another way"
    return null
  },

  async run({ model, instructions, prompt, maxOutputTokens, onText, dispatch }, workspace: Workspace, ledger): Promise<TurnEnd> {
    // A file, because everybody on this machine can read the arguments of a process.
    const system = await workspace.file("instructions.txt", instructions)
    // * It becomes the `max_tokens` of the request.
    const limit = { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens) }
    const session = workspace.open([...ARGUMENTS, "--model", model, "--system-prompt-file", system], limit)
    await dispatch(() => {
      session.send({ type: "user", message: { role: "user", content: prompt } })
      session.endInput()
    })

    let text = ""
    let started: unknown = null
    let stopReason: string | null = null
    let isWhole = false
    let isChecked = false
    for await (const frame of session.frames) {
      if (frame.type === "system" && frame.subtype === "init") {
        const init = Init.safeParse(frame)
        if (!init.success) throw broken("did not say what it can do")
        const { tools, mcp_servers, plugins, apiKeySource, claude_code_version } = init.data
        if (tools.length > 0 || mcp_servers.length > 0 || plugins.some(({ path }) => path !== "builtin")) throw misconfigured("Claude Code offered tools of its own")
        if (apiKeySource !== "none") throw misconfigured("Claude Code would bill an API key")
        if (!claudeCode.versions.includes(claude_code_version) || !isSameModel(model, init.data.model)) throw misconfigured("Claude Code started with another version or model")
        isChecked = true
      } else if (frame.type === "system" && frame.subtype === "api_retry") {
        // The request before it failed, and the tool is about to send another one.
        ledger.requests = Math.max(ledger.requests, 1)
        throw refusalOf(frame.error_status)
      } else if (frame.type === "rate_limit_event") {
        const report = RateLimit.safeParse(frame)
        if (!report.success) continue
        if (report.data.rate_limit_info.isUsingOverage) throw misconfigured("The Claude Code account pays extra for this usage. Turn extra usage off for it")
        if (report.data.rate_limit_info.status === "rejected") throw refusalOf(429)
      } else if (frame.type === "control_request" || frame.type === "user") {
        // It asks for a permission or tells the result of a tool. Neither can come from an answer alone.
        throw broken("tried to do more than answer")
      } else if (frame.type === "stream_event") {
        const event = StreamEvent.safeParse(frame.event)
        if (!event.success) continue
        const { data } = event
        if (!isChecked) throw broken("answered before it said what it can do")
        if (data.type === "message_start") {
          ledger.requests += 1
          if (ledger.requests > 1) throw broken("asked its model a second time")
          ledger.model = data.message.model
          started = data.message.usage
          if (!isSameModel(model, data.message.model)) throw misconfigured("Another model answered than the one in the profile")
        } else if (ledger.requests === 0 || isWhole) {
          throw broken("mixed up the parts of its answer")
        } else if (data.type === "content_block_start") {
          if (!CONTENT.has(data.content_block.type)) throw new OperationError(MalformedOutput, "The answer calls an unknown tool or has unreadable arguments")
        } else if (data.type === "content_block_delta") {
          if (data.delta.type !== "text_delta" || !data.delta.text) continue
          text += data.delta.text
          onText(data.delta.text)
        } else if (data.type === "message_delta") {
          stopReason = data.delta.stop_reason ?? stopReason
          ledger.usage = readUsage(started, data.usage)
        } else {
          isWhole = true
        }
      } else if (frame.type === "result") {
        // The budget above ends every turn, so its own verdict tells nothing. What counts is whether the answer came to its end.
        if (!isWhole && ledger.requests === 0) throw refusalOf(frame.api_error_status)
        break
      }
    }
    if (!isWhole || stopReason === null) throw broken("broke off its answer")
    const finish = STOPS[stopReason]
    if (!finish) throw new OperationError(MalformedOutput, "The answer ended for an unknown reason")
    return { text, finish }
  },
}
