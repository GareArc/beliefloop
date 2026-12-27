// The variants of the reasoning experiments, and the wrapper that applies one to the real Investigator. Nothing in `src/`
// knows them. See evals/investigator/reasoning/README.md for the questions and the results.
//
// A variant changes how the model is asked, never what the records say, which Seeds are asked or how an answer is checked:
// the answer always goes through the validation, the repair and the recording of the Investigator.
import { AsyncLocalStorage } from "node:async_hooks"
import { z } from "zod"
import {
  type CognitiveRead,
  type ExecutionContext,
  type GenerationRequest,
  type GenerationResult,
  type Investigator,
  type ModelGateway,
  type ModelMessage,
  ModelPurpose,
  type ModelUsage,
  OperationError,
  OperationErrorCode,
  type RunActor,
  type RunAllowance,
  type ToolCall,
} from "../contracts"
import { aroundSeeds, type LocalNote, linksByCode, pathsOf, renderAssistance, wordingOf } from "./experiment-assistance"
import { createCompact } from "./experiment-compact"
import { PLAIN_WRITE, plainAnswer, SHORT_INSTRUCTIONS } from "./experiment-prompts"

// The values of the vendor. `high` is what it does if nothing is said.
export type Effort = "none" | "low" | "high"
export type Assistance = "code" | "local" | "path" | "gold path"
export type Variant = {
  why: string
  // How hard the model reasons, in the final answers and repairs or in every call.
  effort?: Effort
  effortIn?: "answers" | "everything"
  // The same obligations in fewer words.
  isShort?: true
  // The answer without the fields that code can fill in.
  isPlain?: true
  // Every decision as today, each record once with its role.
  isCompact?: true
  // Hints beside the records. They are marked as hints, and the records stay complete.
  assistance?: Assistance[]
  // Which set of prepared local judgments is used. The others are damaged on purpose.
  notes?: "prepared" | "wrong" | "incomplete" | "misleading"
  // Only the judgments that touch a Seed or a record that is connected with one.
  isNear?: true
  // One final answer per Seed, all from the same evidence.
  isIndependent?: true
  // The exploration ends without results, and one more request asks for all of them.
  isSeparate?: true
  // What counts toward the token limit: every token as today, or a cached one as a fiftieth.
  counts?: "all" | "new"
  // An answer that was cut off is asked for once more without reasoning, from a budget of its own.
  hasReserve?: true
  seedsPerUnit?: number
  // The limits of one unit. Without them those of the settings hold.
  tokens?: (seedsInGroup: number, seedsInUnit: number) => number
  calls?: (seedsInGroup: number, seedsInUnit: number) => number
}

const LIMIT = 60_000
const CALLS = 10
export const VARIANTS: Record<string, Variant> = {
  // Live runs
  "group": { why: "As implemented" },
  "group-large": { why: "The group with as much as all its Seeds would get alone", tokens: group => LIMIT * group, calls: group => CALLS * group },
  "solo": { why: "One investigation per Seed, each with the whole limit", seedsPerUnit: 1 },
  "solo-share": { why: "One investigation per Seed, all together with the limit of one group", seedsPerUnit: 1, tokens: group => Math.round(LIMIT / group), calls: () => CALLS },
  "pairs": { why: "At most two Seeds in one investigation", seedsPerUnit: 2 },
  "count-new": { why: "Cached input counts a fiftieth toward the limit", counts: "new" },
  "reserve": { why: "A second answer without reasoning if the first is cut off", hasReserve: true },
  "count-new-reserve": { why: "Both", counts: "new", hasReserve: true },
  "shared-each": { why: "One exploration for the group, then one answer per Seed from the same evidence. Counts new tokens, because it reads the same evidence again", isIndependent: true, counts: "new" },
  // Their answers have low effort only where a limit ended the exploration. Otherwise they follow in its conversation, at the
  // default effort. The results of phase 0.5 were made like this, so it stays.
  "shared-each-low": { why: "The same, with low effort in about half of the answers", isIndependent: true, counts: "new", effort: "low" },
  "answers-low": { why: "Exploration as today, then one answer for all Seeds, mostly with low effort", isSeparate: true, effort: "low" },
  "low-everywhere": { why: "Less reasoning in every call", effort: "low", effortIn: "everything" },
  // Final answers from recorded evidence, and live where that says so
  "final": { why: "The final answer as implemented" },
  "low": { why: "Low reasoning effort", effort: "low" },
  "none": { why: "No reasoning", effort: "none" },
  "short": { why: "Instructions with the same obligations in fewer words", isShort: true },
  "each": { why: "One final answer per Seed from the shared evidence", isIndependent: true },
  "each-low": { why: "The same with low effort", isIndependent: true, effort: "low" },
  "plain": { why: "Code fills in citations, delivery and what was set aside", isPlain: true },
  "plain-low": { why: "The same with low effort", isPlain: true, effort: "low" },
  "links": { why: "Shared names and sources, found by code", assistance: ["code"] },
  "local": { why: "Prepared judgments about pairs of records", assistance: ["local"], notes: "prepared" },
  "local-near": { why: "Only the judgments around the Seeds", assistance: ["local"], notes: "prepared", isNear: true },
  "paths": { why: "Paths that code composes from these judgments", assistance: ["path"], notes: "prepared" },
  "gold-path": { why: "PRIVILEGED: the path that the label names", assistance: ["gold path"] },
  "combined": { why: "Plain answer, links and prepared judgments", isPlain: true, assistance: ["code", "local"], notes: "prepared" },
  "combined-low": { why: "The same with low effort", isPlain: true, assistance: ["code", "local"], notes: "prepared", effort: "low" },
  "local-low": { why: "Prepared judgments with low effort", assistance: ["local"], notes: "prepared", effort: "low" },
  "local-wrong": { why: "ROBUSTNESS: a third of the prepared judgments is wrong", assistance: ["local"], notes: "wrong" },
  "local-incomplete": { why: "ROBUSTNESS: no judgment about the records of the label", assistance: ["local"], notes: "incomplete" },
  "compact": { why: "Every decision as today, each record once with its role, nothing that has a usual value", isCompact: true },
  "compact-low": { why: "The same with low effort", isCompact: true, effort: "low" },
  "local-misleading": { why: "ROBUSTNESS: false exceptions and false conflicts at the Seeds", assistance: ["local"], notes: "misleading" },
}

// ---- Reasoning effort. The gateway of the product has no such setting, so the experiment adds it to the request on its way
// out and keeps what the vendor says about each call.

export type SentUsage = { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number }
export type Phase = "plan" | "explore" | "answer" | "repair"
export type SentCall = { at: string; phase?: Phase; variant: string; scenario: string; effort: Effort | null; sent: { reasoning_effort: unknown; thinking: unknown; max_tokens: unknown; tools: number }; status: number; finish: string | null; model: string | null; usage: SentUsage | null; hasReasoning: boolean }
type Asking = { effort: Effort | null; phase?: Phase; variant: string; scenario: string; note(call: SentCall): void; admit(): void }
const asking = new AsyncLocalStorage<Asking>()
const Body = z.looseObject({ max_tokens: z.unknown(), tools: z.array(z.unknown()).optional() })
const Reply = z.object({ model: z.string().nullish(), choices: z.array(z.object({ finish_reason: z.string().nullish(), message: z.object({ reasoning_content: z.string().nullish() }) })).default([]), usage: z.object({ prompt_tokens: z.number(), prompt_cache_hit_tokens: z.number().default(0), completion_tokens: z.number(), completion_tokens_details: z.object({ reasoning_tokens: z.number().nullish() }).nullish() }).nullish() })

export function installEffort(host = "api.deepseek.com") {
  const send = globalThis.fetch
  const withEffort = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const now = asking.getStore()
    if (!now || typeof init?.body !== "string" || new URL(input instanceof Request ? input.url : input).host !== host) return send(input, init)
    const body = Body.parse(JSON.parse(init.body))
    // Both fields, as the vendor documents them: the mode, and how much of it.
    const control = now.effort === null ? {} : now.effort === "none" ? { thinking: { type: "disabled" } } : { thinking: { type: "enabled" }, reasoning_effort: now.effort }
    const asked = { ...body, ...control }
    now.admit()
    const response = await send(input, { ...init, body: JSON.stringify(asked) })
    const reply = Reply.safeParse(await response.clone().json().catch(() => null)).data
    const choice = reply?.choices[0]
    const usage = reply?.usage
    now.note({
      at: new Date().toISOString(), ...(now.phase && { phase: now.phase }), variant: now.variant, scenario: now.scenario, effort: now.effort,
      sent: { reasoning_effort: asked.reasoning_effort ?? null, thinking: asked.thinking ?? null, max_tokens: asked.max_tokens ?? null, tools: body.tools?.length ?? 0 },
      status: response.status, finish: choice?.finish_reason ?? null, model: reply?.model ?? null,
      usage: usage ? { inputTokens: usage.prompt_tokens, cachedInputTokens: usage.prompt_cache_hit_tokens, outputTokens: usage.completion_tokens, reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0 } : null, hasReasoning: Boolean(choice?.message.reasoning_content),
    })
    return response
  }
  globalThis.fetch = Object.assign(withEffort, { preconnect: send.preconnect })
}

export const sendAs = <T>({ setting, effort, phase }: { setting: Setting; effort: Effort | null; phase: Phase }, send: () => Promise<T>) =>
  asking.run({ effort, phase, variant: setting.name, scenario: setting.scenario, note: setting.note, admit: setting.admit }, send)

// ---- Recorded exploration

// What a live run did before its final answer. Replayed on the same prepared databases it opens the same records.
export const Snapshot = z.object({ run: z.string(), scenario: z.string(), seeds: z.array(z.string()), plan: z.unknown(), rounds: z.array(z.array(z.object({ id: z.string(), name: z.string(), input: z.unknown() }))) })
export type Snapshot = z.infer<typeof Snapshot>

// ---- The limits of one unit

const CACHED_WEIGHT = 1 / 50
export const counted = (usage: ModelUsage, counts: Variant["counts"]): number => {
  const cached = usage.cachedInputTokens ?? 0
  return counts === "new" ? Math.round(usage.inputTokens - cached + cached * CACHED_WEIGHT + usage.outputTokens) : usage.totalTokens
}

// The limits that the variant sets, inside those of the run, which stay as hard limits.
function createLimits(hard: RunAllowance, limits: { tokens: number; calls: number }, counts: Variant["counts"]): RunAllowance {
  let { tokens, calls } = limits
  return {
    remaining: () => ({ tokens: Math.min(tokens, hard.remaining().tokens), modelCalls: Math.min(calls, hard.remaining().modelCalls) }),
    startCall() {
      if (tokens === 0 || calls === 0 || !hard.startCall()) return false
      calls -= 1
      return true
    },
    recordUsage(usage) {
      hard.recordUsage(usage)
      if (usage) tokens = Math.max(0, tokens - counted(usage, counts))
    },
  }
}

// ---- The wrapper

export type Ports = { read: CognitiveRead; gateway: ModelGateway }
export type Setting = {
  name: string
  variant: Variant
  scenario: string
  seedsInGroup: number
  limits: { tokens: number; calls: number }
  snapshot: Snapshot | null
  // Prepared judgments and the paths of the labels, by the names of the corpus, and the name of each record by its wording.
  notes: LocalNote[]
  goldPath: string[][]
  nameOf: Map<string, string>
  note(call: SentCall): void
  // Throws once the money of the experiment is spent.
  admit(): void
  // Tells apart runs that saw different evidence.
  sawEvidence(digest: string): void
}

type Request = GenerationRequest<unknown>
const NOWHERE = { runId: "00000000-0000-4000-8000-000000000000", sequence: 0 }
// The two calls that an investigation keeps for its final answer and the repair.
const LAST_CALLS = 2
const MANY = 1_000_000

export function vary(create: (ports: Ports) => Investigator, { read, gateway }: Ports, setting: Setting): Investigator {
  const { variant, snapshot } = setting
  const compact = variant.isCompact ? createCompact() : null
  return {
    async investigate(unit, context) {
      const own = { tokens: variant.tokens?.(setting.seedsInGroup, unit.seeds.length) ?? setting.limits.tokens, calls: variant.calls?.(setting.seedsInGroup, unit.seeds.length) ?? setting.limits.calls }
      const limits = snapshot ? null : createLimits(context.allowance, own, variant.counts)
      const replay = snapshot && createReplay(snapshot)
      // Once the recorded rounds are over, the Investigator sees only its last two calls and answers from what was opened.
      const allowance = limits ?? { ...context.allowance, remaining: () => ({ tokens: MANY, modelCalls: replay!.isOver() ? LAST_CALLS : MANY }) }
      const varied: ModelGateway = {
        async generate<T>(request: GenerationRequest<T>, inside: ExecutionContext<RunActor>): Promise<GenerationResult<T>> {
          const recorded = replay?.next(request)
          if (recorded) return recorded as GenerationResult<T>
          const isFinal = request.tools.length === 0 && request.purpose !== ModelPurpose.Planning
          const effort = variant.effort && (isFinal || variant.effortIn === "everything") ? variant.effort : null
          const ask = <V>(asked: GenerationRequest<V>, how = effort, within = inside) =>
            asking.run({ effort: how, variant: setting.name, scenario: setting.scenario, note: setting.note, admit: setting.admit }, () => gateway.generate(asked, within))
          const shared = seedsAskedFor(request)
          // The answers to the single Seeds come after the exploration and never compete with it for calls.
          const spare: RunAllowance = { ...context.allowance, remaining: () => ({ tokens: MANY, modelCalls: MANY }), recordUsage: usage => (limits ?? context.allowance).recordUsage(usage) }
          if (!isFinal) {
            const isShared = request.purpose !== ModelPurpose.Planning && (variant.isSeparate === true || (variant.isIndependent === true && shared.length > 1))
            // The request for the results goes, or the model writes them all before it is asked for each.
            const exploring = isShared ? { ...request, messages: request.messages.map(message => (message.role === "user" ? { ...message, content: message.content.replace(ASKED_TO_EXPLORE, ONLY_EXPLORE) } : message)) } : request
            if (isShared && !textOf(exploring).includes(ONLY_EXPLORE)) throw new Error("The request to explore has another form than the experiment expects")
            const result = await ask(exploring)
            if (!isShared || result.type !== "output") return result
            // The conversation goes on, so that the vendor has the evidence in its cache.
            if (!variant.isIndependent) return ask(askedForAll(exploring, shared), effort, { ...inside, allowance: spare })
            return answerEach({ ...exploring, maxOutputTokens: ANSWER_TOKENS }, shared, asked => ask(asked, effort, { ...inside, allowance: spare }))
          }
          setting.sawEvidence(new Bun.CryptoHasher("sha256").update(textOf(request)).digest("hex").slice(0, 16))
          const shaped = change(request, setting) as GenerationRequest<T>
          const changed = compact ? compact(shaped) : shaped
          const answer = async (asked: GenerationRequest<T>): Promise<GenerationResult<T>> => {
            try {
              return await ask(asked)
            } catch (error) {
              if (!variant.hasReserve || !(error instanceof OperationError) || error.code !== OperationErrorCode.TruncatedOutput) throw error
              // Paid from the reserve, so that exploration can never have used it up.
              return ask(asked, "none", { ...inside, allowance: { ...context.allowance, remaining: () => ({ tokens: MANY, modelCalls: LAST_CALLS }) } })
            }
          }
          return variant.isIndependent && shared.length > 1 ? answerEach(changed, shared, asked => ask(asked, effort, { ...inside, allowance: spare })) : answer(changed)
        },
      }
      return create({ read, gateway: varied }).investigate(unit, { ...context, allowance })
    },
  }
}

const textOf = (request: Request) => request.messages.map(message => (message.role === "user" ? message.content : "")).join("\n")
const FOR_EACH = /exactly one result for each of ([S\d, ]+?)\./
const REPAIRED = /could not be accepted for ([S\d, ]+?)\./
export function seedsAskedFor(request: Pick<Request, "messages">): string[] {
  const text = textOf(request as Request)
  return (FOR_EACH.exec(text) ?? REPAIRED.exec(text))?.[1]?.split(", ") ?? []
}

function createReplay({ plan, rounds }: Snapshot) {
  let isPlanned = false
  let round = 0
  return {
    isOver: () => isPlanned && round >= rounds.length,
    next({ purpose, tools }: Request): GenerationResult<unknown> | null {
      if (purpose === ModelPurpose.Planning) {
        isPlanned = true
        return { trace: NOWHERE, usage: null, type: "output", output: plan }
      }
      const toolCalls = tools.length > 0 ? rounds[round] : undefined
      if (!toolCalls) return null
      round += 1
      return { trace: NOWHERE, usage: null, type: "tool_calls", message: { role: "assistant", content: "", toolCalls: toolCalls as ToolCall[] } }
    },
  }
}

const appended = (messages: ModelMessage[], content: string): ModelMessage[] => {
  const last = messages.at(-1)
  return last?.role === "user" ? [...messages.slice(0, -1), { role: "user", content: `${last.content}\n\n${content}` }] : [...messages, { role: "user", content }]
}
const askedForAll = <T>(request: GenerationRequest<T>, seeds: string[]): GenerationRequest<T> => ({
  ...request, messages: appended(request.messages, `The investigation is over. Do not search further. Answer now with exactly one result for each of ${seeds.join(", ")}.`),
})

// The first answer fills the vendor's cache with the shared part, and the others follow at the same time. A Seed whose answer
// is lost has no result, so the Investigator repairs that Seed alone.
async function answerEach<T>(request: GenerationRequest<T>, seeds: string[], answer: (request: GenerationRequest<T>) => Promise<GenerationResult<T>>): Promise<GenerationResult<T>> {
  const only = (seed: string) =>
    appended(request.messages, `This answer is for ${seed} alone: give exactly one result, for ${seed}. The other Seeds are answered separately from the same records. Use whatever they show. Do not search further.`)
  const one = (seed: string) =>
    answer({ ...request, messages: only(seed), maxOutputTokens: ANSWER_TOKENS }).catch((error: unknown) => {
      if (error instanceof OperationError && (error.code === OperationErrorCode.TruncatedOutput || error.code === OperationErrorCode.MalformedOutput)) return null
      throw error
    })
  const [first, ...rest] = seeds
  const answers = [await one(first!), ...(await Promise.all(rest.map(one)))].filter(result => result !== null)
  if (answers.length === 0) throw new OperationError(OperationErrorCode.TruncatedOutput, "No answer was complete")
  const results = answers.flatMap(result => (result.type === "output" ? (result.output as { results: unknown[] }).results : []))
  return { ...answers.at(-1)!, type: "output", output: { results } as T }
}
const ASKED_TO_EXPLORE = /Investigate with the tools, or answer now if this is enough\. The answer needs exactly one result for each of [S\d, ]+\./
const ONLY_EXPLORE = `Investigate all Seeds with the tools. Give no result yet. As soon as nothing more is worth reading, answer {"results": []} and nothing else. The results are then asked for one Seed at a time, in this conversation.`
// What the Investigator allows for the answer to one Seed.
const ANSWER_TOKENS = 14_000

// How the final request of this variant differs from the implemented one.
export function change(request: Request, { variant, notes, goldPath, nameOf }: Pick<Setting, "variant" | "notes" | "goldPath" | "nameOf">): Request {
  const [message, ...others] = request.messages
  if (message?.role !== "user" || others.length > 0) return request
  let { instructions } = request
  if (variant.isShort) instructions = SHORT_INSTRUCTIONS
  if (variant.isPlain) instructions = PLAIN_WRITE(instructions)
  let { content } = message
  if (variant.assistance) {
    const records = recordsIn(content)
    const links = variant.assistance.includes("code") ? linksByCode(records) : []
    const keys = new Map(records.flatMap(record => (nameOf.has(wordingOf(record)) ? [[nameOf.get(wordingOf(record))!, record.key] as const] : [])))
    const known = notes.flatMap(({ pair: [a, b], ...note }) => (keys.has(a) && keys.has(b) ? [{ ...note, pair: [keys.get(a)!, keys.get(b)!] as [string, string] }] : []))
    const local = variant.assistance.includes("local") ? (variant.isNear ? aroundSeeds(known) : known) : []
    const paths = variant.assistance.includes("path") ? pathsOf(known, records) : variant.assistance.includes("gold path") ? goldPath.map(path => path.flatMap(name => keys.get(name) ?? [])).filter(path => path.length > 1) : []
    const assistance = renderAssistance({ links, local, paths })
    if (assistance) content = insertBefore(content, "\n\nSearched so far: ", assistance)
  }
  return { ...request, instructions, messages: [{ role: "user", content }], ...(variant.isPlain && { output: plainAnswer(recordsIn(message.content).map(({ key }) => key)) }) }
}

function insertBefore(text: string, mark: string, added: string): string {
  const at = text.indexOf(mark)
  if (at < 0) throw new Error("The final request has another form than the experiment expects")
  return `${text.slice(0, at)}\n\n${added}${text.slice(at)}`
}

export type ShownRecord = { key: string; [field: string]: unknown }
// The records of a final request. Each stands on a line of its own.
export const recordsIn = (content: string): ShownRecord[] =>
  content.slice(0, content.indexOf("\n\nSearched so far: ")).split("\n").flatMap(line => {
    if (!line.startsWith('{"key":')) return []
    return [JSON.parse(line) as ShownRecord]
  })
