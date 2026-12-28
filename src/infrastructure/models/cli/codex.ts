import { existsSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { type ModelUsage, OperationError, OperationErrorCode } from "../../../../contracts"
import { CliDriver } from "../../../modules/models"
import { type Driver, Finish } from "./driver"
import { broken, type Frame, parsed, type Session, type Workspace } from "./session"

const { Misconfigured, Unavailable } = OperationErrorCode
const misconfigured = (message: string) => new OperationError(Misconfigured, message)

// REFUSED at present, see REFUSED_DRIVERS: nothing limits the output, one tool of the vendor remains in each request, the limit of
// one request is a feature "under development", and after an answer 401 the tool asks a second time all the same. The driver is
// complete, so that a later version can be checked against the same demands with scripts/smoke-cli-offline.ts.

const PROVIDER = "beliefloop"
// The address that the tool itself uses for a ChatGPT login. A provider of our own is the only documented way to turn its
// retries off.
const provider = `{name="${PROVIDER}",base_url="https://chatgpt.com/backend-api/codex",wire_api="responses",requires_openai_auth=true,request_max_retries=0,stream_max_retries=0,supports_websockets=false}`
const SETTINGS = [
  `forced_login_method="chatgpt"`,
  `model_provider="${PROVIDER}"`,
  `model_providers.${PROVIDER}=${provider}`,
  `web_search="disabled"`,
  "project_doc_max_bytes=0",
  `history.persistence="none"`,
  "agents.enabled=false",
  "skills.include_instructions=false",
  "include_environment_context=false",
  "include_permissions_instructions=false",
  "include_apps_instructions=false",
  // One request: the first output token spends it, and the tool looks at it before each request.
  "features.rollout_budget={enabled=true,limit_tokens=1000000000,reminder_at_remaining_tokens=[],prefill_token_weight=0.0,sampling_token_weight=1000000000.0}",
]
const configured = (settings: readonly string[]) => settings.flatMap(setting => ["-c", setting])

const Tokens = z.int().nonnegative()
const Count = z.object({ totalTokens: Tokens, inputTokens: Tokens, cachedInputTokens: Tokens, outputTokens: Tokens, reasoningOutputTokens: Tokens })
const UsageUpdate = z.object({ tokenUsage: z.object({ total: Count, last: Count }) })
const Thread = z.object({ thread: z.object({ id: z.string() }), model: z.string().optional() })
const Item = z.object({ item: z.object({ type: z.string(), text: z.string().optional() }) })
const Completed = z.object({ turn: z.object({ status: z.string(), error: z.object({ codexErrorInfo: z.unknown() }).nullish() }) })
const Catalog = z.object({ models: z.array(z.looseObject({ slug: z.string() })) })
// Everything else is a tool of its own, or its result.
const HARMLESS = new Set(["userMessage", "agentMessage", "reasoning"])

const usageOf = ({ inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens }: z.infer<typeof Count>): ModelUsage => ({
  inputTokens,
  cachedInputTokens,
  outputTokens,
  reasoningTokens: reasoningOutputTokens,
  totalTokens: inputTokens + outputTokens,
})

// The catalog of the tool with one model in it, which offers no way to edit files and none to look for tools.
async function writeCatalog(workspace: Workspace, model: string): Promise<string> {
  const { output } = await workspace.command(["debug", "models", "--bundled"])
  const entry = Catalog.safeParse(parsed(output)).data?.models.find(({ slug }) => slug === model)
  if (!entry) throw misconfigured("Codex does not know the model of the profile")
  const reduced = { ...entry, apply_patch_tool_type: null, supports_search_tool: false, shell_type: "disabled", experimental_supported_tools: [], input_modalities: ["text"], base_instructions: "", model_messages: null }
  return workspace.file("catalog.json", JSON.stringify({ models: [reduced] }))
}

// Each version has other features, and one that is on can bring a tool. So all of them are turned off by name, but for those
// that the tool lists and does not accept as an option.
const UNSETTABLE = new Set(["defer_async_user_messaging", "defer_goal_tools", "hide_model_catalog_in_context", "model_catalog_lookup", "pets", "pets_creation"])
async function featuresOff(workspace: Workspace): Promise<string[]> {
  const { code, output } = await workspace.command(["features", "list"])
  if (code !== 0) throw broken("did not list its features")
  return output.split("\n").flatMap(line => {
    const columns = line.trim().split(/\s+/)
    return columns.at(-1) === "true" && !columns.includes("removed") && /^\w+$/.test(columns[0]!) && !UNSETTABLE.has(columns[0]!) ? [`features.${columns[0]}=false`] : []
  })
}

// Talks JSON-RPC. `onNotice` gets what comes between two answers.
function connect({ send, frames }: Session, onNotice: (method: string, params: unknown) => void) {
  let nextId = 0
  async function read(): Promise<Frame> {
    const { value, done } = await frames.next()
    if (done) throw broken("broke off its answer")
    // A question to the program: a permission, or a tool to run.
    if (value.method !== undefined && value.id !== undefined) throw broken("tried to do more than answer")
    if (typeof value.method === "string") onNotice(value.method, value.params)
    return value
  }
  return {
    read,
    notify: (method: string) => send({ method }),
    // Returns the ID, for a request whose sending is decided elsewhere.
    ask(method: string, params: object): number {
      nextId += 1
      send({ id: nextId, method, params })
      return nextId
    },
    async answerTo<T>(id: number, schema: z.ZodType<T>): Promise<T> {
      for (;;) {
        const frame = await read()
        if (frame.id !== id) continue
        const result = schema.safeParse(frame.result)
        if (!result.success) throw broken("refused a step of its own protocol")
        return result.data
      }
    },
  }
}

export const codex: Driver = {
  name: CliDriver.Codex,
  versions: ["0.180.0"],
  account: { login: ["login", "--device-auth"], status: ["login", "status"], logout: ["logout"] },
  environment: home => ({ HOME: home, CODEX_HOME: home }),

  async version(workspace) {
    const { code, output } = await workspace.command(["--version"])
    return code === 0 ? (/(\d+\.\d+\.\d+)\s*$/.exec(output)?.[1] ?? null) : null
  },

  async loginProblem(workspace, home) {
    // They can add tools, instructions and another provider, and only some of it can be turned off from outside.
    if (["config.toml", "AGENTS.md", "AGENTS.override.md"].some(name => existsSync(join(home, name)))) return "The directory of Codex holds settings or instructions of its own. Use a directory that holds only its login"
    // Its app server can be asked for the account as well, but waits for the network to answer that.
    const { code, output, notes } = await workspace.command(["login", "status"])
    if (code !== 0) return "Codex is not signed in"
    return /^Logged in using ChatGPT\s*$/m.test(`${output}\n${notes}`) ? null : "Codex is not signed in with ChatGPT, so its calls could be billed in another way"
  },

  async run({ model, instructions, prompt, maxOutputTokens, onText, dispatch }, workspace, ledger) {
    const catalog = await writeCatalog(workspace, model)
    const settings = [...SETTINGS, ...(await featuresOff(workspace)), `model_catalog_json=${JSON.stringify(catalog)}`]
    let text = ""
    let ending: z.infer<typeof Completed>["turn"] | null = null
    const rpc = connect(workspace.open(["app-server", "--strict-config", ...configured(settings)]), (method, params) => {
      if (method === "item/started" || method === "item/completed") {
        const item = Item.safeParse(params).data?.item
        if (!item || !HARMLESS.has(item.type)) throw broken("tried to do more than answer")
      } else if (method === "item/agentMessage/delta") {
        const delta = z.object({ delta: z.string() }).safeParse(params).data?.delta
        if (!delta) return
        text += delta
        onText(delta)
      } else if (method === "model/rerouted") {
        throw misconfigured("Another model answered than the one in the profile")
      } else if (method === "thread/tokenUsage/updated") {
        const usage = UsageUpdate.safeParse(params).data?.tokenUsage
        if (!usage) return
        ledger.requests = usage.total.totalTokens === usage.last.totalTokens ? 1 : 2
        // The total is what the turn cost, also when it asked twice.
        ledger.usage = usageOf(usage.total)
        if (ledger.requests > 1) throw broken("asked its model a second time")
      } else if (method === "turn/completed") {
        ending = Completed.safeParse(params).data?.turn ?? null
        if (!ending) throw broken("broke off its answer")
      }
    })
    await rpc.answerTo(rpc.ask("initialize", { clientInfo: { name: "beliefloop", title: "BeliefLoop", version: "0" }, capabilities: { experimentalApi: true } }), z.unknown())
    rpc.notify("initialized")
    const thread = { cwd: workspace.directory, ephemeral: true, approvalPolicy: "never", sandbox: "read-only", environments: [], baseInstructions: instructions, developerInstructions: "", model }
    const { thread: { id: threadId }, model: chosen = model } = await rpc.answerTo(rpc.ask("thread/start", thread), Thread)
    if (chosen !== model) throw misconfigured("Codex started with another model")
    ledger.model = model
    await dispatch(() => void rpc.ask("turn/start", { threadId, input: [{ type: "text", text: prompt, text_elements: [] }] }))
    while (ending === null) await rpc.read()

    const { status, error } = ending as z.infer<typeof Completed>["turn"]
    // The budget above ends every turn after its answer.
    const isAnswered = status === "completed" || (error?.codexErrorInfo === "sessionBudgetExceeded" && ledger.usage !== null)
    if (!isAnswered) throw endOf(error?.codexErrorInfo)
    // Nothing keeps the tool from writing more. So a longer answer is only found out afterwards, and is not used.
    const isTooLong = ledger.usage !== null && (ledger.usage as ModelUsage).outputTokens > maxOutputTokens
    return { text, finish: isTooLong ? Finish.Truncated : Finish.Complete }
  },
}

function endOf(info: unknown): OperationError {
  if (info === "unauthorized") return misconfigured("Codex is not signed in any more. Sign it in again")
  if (info === "usageLimitExceeded") return new OperationError(Unavailable, "The limit of the Codex account is used up for now")
  return new OperationError(Unavailable, "The provider of Codex did not answer the request")
}
