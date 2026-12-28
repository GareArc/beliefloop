// What a recorded investigation spent and what for: tokens by operation, what the requests were made of, how retrieval
// repeated itself, and where labelled evidence was lost. It reads recorded events only, asks no model and changes nothing.
// Token counts are what the vendor reported. A share of a request is measured in characters, and tokens that are derived from
// it are estimates. Costs are list prices applied to reported tokens, never a bill.
import { z } from "zod"
import { OperationErrorCode, type TraceEvent } from "@beliefloop/contracts"
import { type Association, callsOf, type Evidence, Expected, type Expectation, type ExpectationScore, Finding, Outcome, type RecordedCall, Trial } from "../evals/investigator/evaluation"

// ---- Model calls

// What a call was for. It never depends on how the call ended, so a failed answer stays an answer.
export const Phase = {
  Planning: "planning",
  Exploration: "exploration",
  Answer: "final answer",
  Repair: "repair",
  // The request allowed both, and the record does not show which one the model was at.
  Either: "exploration or answer",
  Unknown: "unknown",
  Embedding: "embedding",
} as const
export type Phase = (typeof Phase)[keyof typeof Phase]

export const CallOutcome = {
  Success: "successful",
  // The output limit, reasoning included.
  Truncated: "truncated",
  Timeout: "timeout",
  Provider: "provider failure",
  Invalid: "invalid output",
  Refused: "refused by a budget",
  Other: "other failure",
  // The record ends before the call does.
  Unfinished: "unfinished",
} as const
export type CallOutcome = (typeof CallOutcome)[keyof typeof CallOutcome]
const OUTCOMES: Record<string, CallOutcome> = {
  [OperationErrorCode.TruncatedOutput]: CallOutcome.Truncated, [OperationErrorCode.Timeout]: CallOutcome.Timeout, [OperationErrorCode.Unavailable]: CallOutcome.Provider,
  [OperationErrorCode.MalformedOutput]: CallOutcome.Invalid, [OperationErrorCode.BudgetExhausted]: CallOutcome.Refused,
}

const Usage = z.object({
  inputTokens: z.number(), cachedInputTokens: z.number().nullable(), outputTokens: z.number(), reasoningTokens: z.number().nullable(), totalTokens: z.number(),
})
export type Usage = z.infer<typeof Usage>
const Message = z.object({ role: z.enum(["user", "assistant", "tool"]), content: z.unknown(), toolCalls: z.array(z.unknown()).optional() })
const Request = z.object({ instructions: z.string(), messages: z.array(Message), tools: z.array(z.unknown()).default([]), outputSchema: z.unknown() })
type Request = z.infer<typeof Request>
const Reply = z.object({ content: z.string().default(""), toolCalls: z.array(z.unknown()).default([]), finishReason: z.string().optional() })

export type ModelCall = {
  phase: Phase
  outcome: CallOutcome
  // Whether tools were offered. A final answer without them comes from a fresh request, after a limit or a stall.
  hasTools: boolean
  // An answer that was asked for one Seed alone, by an experiment.
  isForOneSeed: boolean
  model: string
  // A transport retry of the gateway, which is another physical call.
  isRetry: boolean
  failed: boolean
  // The answer reached the output limit, reasoning included, and is worth nothing.
  cutOff: boolean
  usage: Usage | null
  latencyMs: number | null
  // Characters of the recorded request by what they are for. Null for a call without a recorded generation request.
  parts: Parts | null
  // Characters that the request before it in the same run had already sent, word for word from the start.
  resentChars: number
  records: Shown[]
}

// What experiments write into a request that offers tools and still leaves only one thing to do. The product writes none of
// it: there, a request with tools lets the model read on or answer. A test compares these with what the experiments send.
const ONLY_EXPLORE = "Give no result yet."
const ONLY_ANSWER = "The investigation is over."
const FOR_ONE_SEED = /This answer is for S\d+ alone/
const ANSWER_BEGINS = /^\s*\{\s*"results"/

const wordsAsked = (request: Request) => request.messages.map(({ role, content }) => (role === "user" && typeof content === "string" ? content : "")).join("\n")

// By the strongest evidence that the trace has: the recorded purpose, then what the request allowed, then what the model
// visibly did. The length of a call or of its reasoning is no evidence.
function phaseOf(call: RecordedCall, request: Request | null): Phase {
  if (call.operation === "model.embed") return Phase.Embedding
  const purpose = call.model?.purpose
  if (purpose === "planning") return Phase.Planning
  if (purpose === "repair") return Phase.Repair
  if (call.operation !== "model.generate" || purpose !== "judgment" || !request) return Phase.Unknown
  const asked = wordsAsked(request)
  if (request.tools.length === 0 || asked.includes(ONLY_ANSWER) || FOR_ONE_SEED.test(asked)) return Phase.Answer
  if (asked.includes(ONLY_EXPLORE)) return Phase.Exploration
  const reply = Reply.safeParse(call.output).data
  if (reply && (reply.toolCalls.length > 0 || reply.finishReason === "tool_calls")) return Phase.Exploration
  const isDone = call.finished && !call.failure && reply !== undefined && reply.finishReason !== "length"
  return isDone || (reply && ANSWER_BEGINS.test(reply.content)) ? Phase.Answer : Phase.Either
}

function outcomeOf({ finished, failure, output }: RecordedCall): CallOutcome {
  if (!finished) return CallOutcome.Unfinished
  if (Reply.safeParse(output).data?.finishReason === "length") return CallOutcome.Truncated
  return failure ? (OUTCOMES[failure.code] ?? CallOutcome.Other) : CallOutcome.Success
}

// ---- What a request is made of

export const PART_NAMES = [
  "instructions", "tool descriptions", "output schema", "seeds", "record content", "record scope", "record administration", "source text",
  "plan and first hits", "queries so far", "hit lists", "own tool calls", "task text and notes",
] as const
export type Part = (typeof PART_NAMES)[number]
export type Parts = Record<Part, number>
// One appearance of a record in one request, by the key that the run gave it.
export type Shown = { key: string; chars: number }

const Keyed = z.looseObject({ key: z.string().regex(/^[A-Z]\d+$/) })
const CONTENT = ["subject", "aspect", "claim"]
const emptyParts = () => Object.fromEntries(PART_NAMES.map(name => [name, 0])) as Parts
const sizeOf = (value: unknown) => (typeof value === "string" ? value : (JSON.stringify(value) ?? "")).length

function parseLine(line: string): unknown {
  if (!line.startsWith("{")) return null
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

// Every character of a request lands in exactly one part.
export function composeRequest(request: Request): { parts: Parts; records: Shown[] } {
  const parts = emptyParts()
  const records: Shown[] = []
  parts.instructions = request.instructions.length
  parts["tool descriptions"] = request.tools.length > 0 ? sizeOf(request.tools) : 0
  parts["output schema"] = sizeOf(request.outputSchema)

  const addRecord = (record: z.infer<typeof Keyed>, chars: number) => {
    records.push({ key: record.key, chars })
    if (record.key.startsWith("S")) return void (parts.seeds += chars)
    const words = CONTENT.reduce((sum, field) => sum + sizeOf(record[field] ?? ""), 0)
    const [scope, text] = [record.scope, record.text].map(value => sizeOf(value ?? ""))
    parts["record content"] += words
    parts["record scope"] += scope!
    parts["source text"] += text!
    parts["record administration"] += chars - words - scope! - text!
  }
  const addText = (text: string) => {
    const lines = text.split("\n")
    for (const [position, line] of lines.entries()) {
      const chars = line.length + (position < lines.length - 1 ? 1 : 0)
      const value = parseLine(line)
      const record = Keyed.safeParse(value)
      if (record.success) addRecord(record.data, chars)
      else if (value !== null) parts["plan and first hits"] += chars
      else if (line.startsWith("Searched so far:")) parts["queries so far"] += chars
      else parts["task text and notes"] += chars
    }
  }
  const addResult = (content: unknown) => {
    const whole = sizeOf(content)
    const result = z.looseObject({ records: z.array(Keyed).default([]), fragment: Keyed.optional(), hits: z.unknown() }).safeParse(content)
    if (!result.success) return void (parts["task text and notes"] += whole)
    const { records: listed, fragment, hits } = result.data
    const before = records.reduce((sum, { chars }) => sum + chars, 0)
    for (const record of fragment ? [...listed, fragment] : listed) addRecord(record, sizeOf(record))
    const recorded = records.reduce((sum, { chars }) => sum + chars, 0) - before
    const names = hits === undefined ? 0 : sizeOf(hits)
    parts["hit lists"] += names
    parts["task text and notes"] += whole - recorded - names
  }
  for (const { role, content, toolCalls } of request.messages) {
    if (role === "assistant") parts["own tool calls"] += sizeOf(content) + (toolCalls ? sizeOf(toolCalls) : 0)
    else if (role === "tool") addResult(content)
    else addText(typeof content === "string" ? content : (JSON.stringify(content) ?? ""))
  }
  return { parts, records }
}

export const total = (parts: Parts) => PART_NAMES.reduce((sum, name) => sum + parts[name], 0)

// What the previous request had sent: the fixed head, if it is the same, and the messages at the start that are the same.
function resent(previous: Request | null, { instructions, tools, outputSchema, messages }: Request): number {
  if (!previous || previous.instructions !== instructions || sizeOf(previous.tools) !== sizeOf(tools) || sizeOf(previous.outputSchema) !== sizeOf(outputSchema)) return 0
  const texts = messages.map(message => JSON.stringify(message))
  const first = previous.messages.findIndex((message, position) => JSON.stringify(message) !== texts[position])
  const same = messages.slice(0, first === -1 ? previous.messages.length : first)
  const head = instructions.length + (tools.length > 0 ? sizeOf(tools) : 0) + sizeOf(outputSchema)
  return head + same.reduce((sum, { content, toolCalls }) => sum + sizeOf(content) + (toolCalls ? sizeOf(toolCalls) : 0), 0)
}

// ---- Retrieval

const Step = z.object({ origin: z.string(), round: z.number(), tool: z.string(), capability: z.string().nullish(), seeds: z.array(z.string()), input: z.unknown() })
const StepResult = z.object({ status: z.string(), gained: z.boolean(), hits: z.array(z.object({ belief_id: z.string() })), opened: z.array(z.string()) })
const Queries = z.object({ queries: z.array(z.string()) })
const Query = z.object({ text: z.string() })

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
const plain = (text: string) => [...wordsOf(text)].sort().join(" ")
// Share of common words. It finds repeated wording and knows nothing about meaning.
export function similarity(a: string, b: string): number {
  const [left, right] = [wordsOf(a), wordsOf(b)]
  const common = [...left].filter(word => right.has(word)).length
  const all = left.size + right.size - common
  return all === 0 ? 1 : common / all
}
export const NEAR_DUPLICATE = 0.6

export type RetrievalAudit = {
  steps: number
  stepsWithoutGain: number
  stepsByOrigin: Record<string, number>
  queries: number
  distinctQueries: number
  // Queries that share most of their words with an earlier one of the unit, exact repetitions included.
  nearDuplicateQueries: number
  searches: number
  // Searches that failed, or that no projection could answer.
  unansweredSearches: number
  hits: number
  uniqueCandidates: number
  // Hits that an earlier search of the unit had already returned.
  repeatedHits: number
  beliefReads: number
  repeatedBeliefReads: number
  sourceReads: number
  repeatedSourceReads: number
  capabilityCalls: number
  // The sum over searches and capability calls, embedding included. They can run at the same time.
  searchMs: number
}

const Hits = z.object({ hits: z.array(z.object({ belief_id: z.string() })) })
// `search` lists what each projection contributed, and a capability answers for one.
const Answered = z.union([z.object({ contributions: z.array(z.object({ status: z.string() })) }).transform(({ contributions }) => contributions.map(({ status }) => status)), z.object({ status: z.string() }).transform(({ status }) => [status])])
const isAnswered = ({ output }: RecordedCall) => Answered.safeParse(output).data?.some(status => status !== "not_ready") ?? false
const repeats = (values: string[]) => values.length - new Set(values).size

const stepsOf = (calls: RecordedCall[]) =>
  calls.filter(({ operation }) => operation === "investigation.retrieve").flatMap(call => {
    const input = Step.safeParse(call.input)
    return input.success ? [{ ...input.data, result: StepResult.safeParse(call.output).data ?? null }] : []
  })

function auditRetrieval(calls: RecordedCall[], timeOf: (call: RecordedCall) => number | null): RetrievalAudit {
  const steps = stepsOf(calls)
  const queries = steps.flatMap(({ input }) => Queries.safeParse(input).data?.queries ?? Query.safeParse(input).data?.text ?? [])
  const searches = calls.filter(({ operation }) => operation === "read.search" || operation === "read.invoke")
  const hits = searches.flatMap(({ output }) => Hits.safeParse(output).data?.hits.map(({ belief_id }) => belief_id) ?? [])
  const inputs = (operation: string) => calls.filter(call => call.operation === operation).map(({ input }) => JSON.stringify(input))
  const [beliefs, sources] = [inputs("read.get"), inputs("read.source")]
  return {
    steps: steps.length,
    stepsWithoutGain: steps.filter(({ result }) => result && !result.gained).length,
    stepsByOrigin: Object.fromEntries([...Map.groupBy(steps, ({ origin }) => origin)].map(([origin, all]) => [origin, all.length])),
    queries: queries.length,
    distinctQueries: new Set(queries.map(plain)).size,
    nearDuplicateQueries: queries.filter((query, position) => queries.slice(0, position).some(earlier => similarity(earlier, query) >= NEAR_DUPLICATE)).length,
    searches: searches.length,
    unansweredSearches: searches.filter(call => !isAnswered(call)).length,
    hits: hits.length,
    uniqueCandidates: new Set(hits).size,
    repeatedHits: repeats(hits),
    beliefReads: beliefs.length,
    repeatedBeliefReads: repeats(beliefs),
    sourceReads: sources.length,
    repeatedSourceReads: repeats(sources),
    capabilityCalls: inputs("read.invoke").length,
    searchMs: searches.reduce((sum, call) => sum + (timeOf(call) ?? 0), 0),
  }
}

function originsOf(calls: RecordedCall[], beliefOf: Map<string, string>): Origins {
  const origins: Origins = { returned: new Map(), opened: new Map() }
  for (const { origin, result } of stepsOf(calls)) {
    const note = (first: Map<string, string>, belief: string | undefined) => belief && !first.has(belief) && first.set(belief, origin)
    for (const { belief_id } of result?.hits ?? []) note(origins.returned, belief_id)
    for (const key of result?.opened ?? []) note(origins.opened, beliefOf.get(key))
  }
  return origins
}

// ---- One unit

const Outcomes = z.object({
  seeds: z.array(z.object({ key: z.string(), status: z.string(), comparison: z.string().nullable(), evidence: z.array(z.object({ key: z.string(), belief: z.object({ belief_id: z.string() }).optional(), use: z.string() })) })),
})
const Ending = z.object({ termination: z.string(), limit: z.string().nullable(), rounds: z.number(), repaired: z.unknown() })

// Which step first returned a Belief and which first opened it, by the ID it has in the database of the run.
export type Origins = { returned: Map<string, string>; opened: Map<string, string> }

export type UnitAudit = {
  seeds: number
  // How each Seed ended: its status and what the comparison found.
  verdicts: string[]
  wallMs: number
  calls: ModelCall[]
  retrieval: RetrievalAudit
  origins: Origins
  // The Beliefs, Seeds left out, that a result rests on.
  adoptedBeliefs: Set<string>
  evidence: {
    // Distinct records that any request showed, the Seeds left out.
    shown: number
    adopted: number
    // Shown records that were opened for more than one Seed.
    shared: number
    // Characters of all appearances of records in all requests, and of each record once.
    cumulativeChars: number
    distinctChars: number
    adoptedChars: number
  }
  ending: { termination: string; limit: string | null; rounds: number } | null
}

export function auditUnit({ seeds, ms, events }: { seeds: string[]; ms: number; events: TraceEvent[] }): UnitAudit {
  const recorded = callsOf(events)
  const times = new Map(events.map(({ runId, sequence, timestamp }) => [`${runId}/${sequence}`, Date.parse(timestamp)]))
  const timeOf = ({ runId, sequence, ended }: RecordedCall) => (ended === null ? null : times.get(`${runId}/${ended}`)! - times.get(`${runId}/${sequence}`)!)
  const previous = new Map<string, Request>()
  const calls = recorded.filter(({ operation }) => operation.startsWith("model.")).map((call): ModelCall => {
    const request = call.operation === "model.generate" ? (Request.safeParse(call.input).data ?? null) : null
    const composed = request && composeRequest(request)
    const resentChars = request ? resent(previous.get(call.runId) ?? null, request) : 0
    if (request) previous.set(call.runId, request)
    return {
      phase: phaseOf(call, request),
      outcome: outcomeOf(call),
      hasTools: (request?.tools.length ?? 0) > 0,
      isForOneSeed: request !== null && FOR_ONE_SEED.test(wordsAsked(request)),
      model: call.charge?.model ?? "unknown",
      isRetry: (call.model?.attempt ?? 1) > 1,
      failed: call.failure !== null,
      cutOff: outcomeOf(call) === CallOutcome.Truncated,
      usage: Usage.safeParse(call.charge?.usage).data ?? null,
      latencyMs: timeOf(call),
      parts: composed?.parts ?? null,
      resentChars,
      records: composed?.records ?? [],
    }
  })
  const end = recorded.findLast(({ operation }) => operation === "investigation.outcome")
  const used = Outcomes.safeParse(end?.output).data?.seeds ?? []
  const uses = used.flatMap(({ key: seed, evidence }) => evidence.map(entry => ({ seed, ...entry })))
  const adopted = new Set(uses.filter(({ use }) => use === "adopted").map(({ key }) => key))
  const beliefOf = new Map(uses.flatMap(({ key, belief }) => (belief ? [[key, belief.belief_id] as const] : [])))
  const openedFor = Map.groupBy(uses.filter(({ use }) => use !== "not_opened"), ({ key }) => key)
  const appearances = calls.flatMap(({ records }) => records).filter(({ key }) => !key.startsWith("S"))
  const once = new Map<string, number>()
  for (const { key, chars } of appearances) once.set(key, Math.max(once.get(key) ?? 0, chars))
  const sum = (sizes: Iterable<number>) => [...sizes].reduce((all, size) => all + size, 0)
  const ending = Ending.safeParse(end?.input).data
  return {
    seeds: seeds.length,
    verdicts: used.map(({ status, comparison }) => (comparison ? `${status}, ${comparison}` : status)),
    wallMs: ms,
    calls,
    retrieval: auditRetrieval(recorded, timeOf),
    origins: originsOf(recorded, beliefOf),
    adoptedBeliefs: new Set([...adopted].flatMap(key => beliefOf.get(key) ?? [])),
    evidence: {
      shown: once.size,
      adopted: [...once.keys()].filter(key => adopted.has(key)).length,
      shared: [...once.keys()].filter(key => (openedFor.get(key)?.length ?? 0) > 1).length,
      cumulativeChars: sum(appearances.map(({ chars }) => chars)),
      distinctChars: sum(once.values()),
      adoptedChars: sum([...once].filter(([key]) => adopted.has(key)).map(([, chars]) => chars)),
    },
    ending: ending ? { termination: ending.termination, limit: ending.limit, rounds: ending.rounds } : null,
  }
}

// ---- Prices

const Price = z.strictObject({ cachedInput: z.number(), uncachedInput: z.number(), output: z.number() })
export const PriceList = z.strictObject({ note: z.string(), source: z.string(), checked: z.string(), unit: z.string(), models: z.record(z.string(), z.record(z.string(), Price)) })
export type Price = z.infer<typeof Price>

// Reasoning is part of the output, so it is never added. Null if the vendor did not say how much was cached.
export function costOf({ inputTokens, cachedInputTokens, outputTokens }: Usage, price: Price): { cachedInput: number; uncachedInput: number; output: number } | null {
  if (cachedInputTokens === null) return null
  const perToken = (tokens: number, rate: number) => (tokens * rate) / 1_000_000
  return {
    cachedInput: perToken(cachedInputTokens, price.cachedInput),
    uncachedInput: perToken(inputTokens - cachedInputTokens, price.uncachedInput),
    output: perToken(outputTokens, price.output),
  }
}

// ---- Where labelled evidence was lost

// What the record shows about an expectation that was not met. Code can prove each of these. None of them is a cause, and none
// says that the reasoning was wrong: the label can be disputable, the question reasonable, or the evidence short of a proof.
// Only somebody who reads the answer can say that. See Reading.
export const Observed = {
  NotStated: "the records do not state the relationship",
  Unavailable: "needed evidence: no projection answered a search",
  NotReturned: "needed evidence: never returned",
  NotOpened: "needed evidence: returned, not opened",
  NotShown: "needed evidence: opened, in no request",
  StageUnknown: "needed evidence: the record does not say how far it got",
  NextNotReturned: "path: an intermediate was shown, the next step was never returned",
  NotCited: "needed evidence: shown, not cited",
  AllCited: "all labelled evidence was cited, the result is not the expected one",
  Citation: "the expected kind of result, but no single one cites all required evidence",
  AnswerLost: "the final answer was lost",
  Limit: "a limit ended the exploration",
  Uncertain: "the label expects uncertainty",
} as const
export type Observed = (typeof Observed)[keyof typeof Observed]

// How far a labelled path was followed. It needs a label that names the intermediate and the next step.
export const Traversal = {
  Returned: "the next step was returned",
  Stopped: "an intermediate was shown, the next step was never returned",
  Before: "no intermediate was shown",
  Unknown: "unknown",
} as const
export type Traversal = (typeof Traversal)[keyof typeof Traversal]

type Stages = ExpectationScore["evidence"][number]["stages"]
export type LossFinding = { isMiss: boolean; observed: Observed[]; traversal: Traversal | null; evidence: { id: string; need: string; loss: Observed | null }[] }

// Several observations can hold, and their order is no ranking. None is named for an expectation that was met.
export function lossesOf(score: ExpectationScore, units: UnitAudit[], { evidence: labelled, association: path }: Pick<Expectation, "evidence" | "association">): LossFinding {
  // Without a valid last answer nothing was cited, and that says nothing about how the evidence was read.
  const isAnswerLost = units.length > 0 && units.every(({ calls }) => calls.findLast(({ phase }) => phase !== Phase.Embedding)?.failed)
  const isSearchable = units.some(({ retrieval }) => retrieval.searches > retrieval.unansweredSearches)
  const { expected, outcome, association, trial, grounded } = score
  const missedLink = association !== null && [Finding.Missed, Finding.Part].some(finding => finding === association.finding)
  const isMiss = outcome === Outcome.Fail || outcome === Outcome.Partial || missedLink
  const evidence = score.evidence.map(({ id, need, stages }) => ({ id, need, loss: lossOf(stages, isSearchable) }))
  const stagesOf = new Map(score.evidence.map(({ id, stages }) => [id, stages]))
  const traversal = path ? traversalOf(path, labelled, stagesOf, isSearchable) : null
  if (!isMiss) return { isMiss, observed: [], traversal, evidence }
  const observed = new Set<Observed>()
  // Helpful evidence counts only where the change is reached through it.
  const counted = evidence.filter(({ need }) => need === "required" || missedLink)
  for (const { loss } of counted) if (loss && !(isAnswerLost && loss === Observed.NotCited)) observed.add(loss)
  if (isAnswerLost) observed.add(Observed.AnswerLost)
  // Another output of the run can cite what the one that counts leaves out, so this is asked before the next.
  else if (trial === Trial.Right && outcome === Outcome.Partial && !grounded) observed.add(Observed.Citation)
  else if (evidence.length > 0 && evidence.every(({ loss }) => loss === null)) observed.add(Observed.AllCited)
  if (association?.relationship === "missing") observed.add(Observed.NotStated)
  if (traversal === Traversal.Stopped) observed.add(Observed.NextNotReturned)
  if (units.some(({ ending }) => ending?.limit && ending.limit !== "stalled")) observed.add(Observed.Limit)
  if (expected === Expected.Uncertain) observed.add(Observed.Uncertain)
  return { isMiss, observed: Object.values(Observed).filter(name => observed.has(name)), traversal, evidence }
}

function lossOf({ retrieved, opened, visible, adopted }: Stages, isSearchable: boolean): Observed | null {
  if (adopted) return null
  if (visible) return Observed.NotCited
  if (opened) return visible === null ? Observed.StageUnknown : Observed.NotShown
  if (retrieved) return Observed.NotOpened
  return isSearchable ? Observed.NotReturned : Observed.Unavailable
}

// The labels name the intermediates (`link`, any one of which leads on), the next step (`consequence`) and the records that
// state the relationship. They do not say where a separate stating record stands in the path. So a stop after the
// intermediate is claimed only if every such record was shown too. Any other visible record proves nothing about the path.
function traversalOf({ link, consequence, stated_by }: Association, labelled: Evidence[], stagesOf: Map<string, Stages>, isSearchable: boolean): Traversal {
  const naming = (names: string[]) => labelled.filter(({ any }) => any.some(name => names.includes(name)))
  const reached = (items: Evidence[]) => items.flatMap(({ id }) => stagesOf.get(id) ?? [])
  const next = reached(naming(consequence))
  if (next.some(({ retrieved }) => retrieved)) return Traversal.Returned
  const between = naming(link)
  if (next.length === 0 || between.length === 0 || !isSearchable) return Traversal.Unknown
  const seen = reached(between)
  if (seen.length > 0 && seen.every(({ opened, visible }) => !opened || visible === false)) return Traversal.Before
  if (!seen.some(({ visible }) => visible === true)) return Traversal.Unknown
  const apart = stated_by.filter(name => !link.includes(name) && !between.some(({ any }) => any.includes(name)))
  const stating = naming(apart)
  const isProven = apart.length === 0 || (stating.length > 0 && reached(stating).every(({ visible }) => visible === true))
  return isProven ? Traversal.Stopped : Traversal.Unknown
}

// ---- What a reader made of a miss

// An interpretation, never a finding of the audit. It says who read the answer.
export const Reading = {
  Semantic: "semantic error",
  Hypothesis: "possible connection not raised",
  Citation: "right result, incomplete citation",
  Uncertainty: "reasonable uncertainty",
  Label: "disputed or underspecified label",
  Insufficient: "the evidence does not decide it",
  NoAnswer: "no answer to read",
  Unknown: "unknown",
} as const
export const ReviewFile = z.strictObject({
  note: z.string(),
  // Who read: an agent is not a person, and its reading confirms no label.
  reader: z.enum(["agent", "person"]),
  reviews: z.array(z.strictObject({ run: z.string(), topic: z.string(), reading: z.enum(Reading), asked_about_the_point: z.boolean().nullable(), why: z.string() })),
})
