import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { type ExecutionContext, type GenerationRequest, type Investigator, type ModelGateway, ModelPurpose, OperationErrorCode, type RunActor, type RunAllowance, type TraceEvent } from "@beliefloop/contracts"
import { auditUnit, CallOutcome, Phase, type Price } from "../../scripts/audit-investigation-units"
import { byPhase, failuresIn, NO_FAILURE, overspend, pathOf, PHASES, REFUSED, spentOn } from "../../scripts/experiment-accounting"
import { separate, separationOf } from "../../scripts/experiment-separation"
import type { Setting } from "../../scripts/experiment-variants"

const PRICE: Price = { cachedInput: 0.003, uncachedInput: 0.15, output: 0.6 }
const FREE = "Seeds: …\n\nInvestigate with the tools, or answer now if this is enough. The answer needs exactly one result for each of S1, S2, S3."
const CONCLUDING = "No more tools are available. Answer now from what was opened, with exactly one result for each of S1, S2, S3. Where"

type Given = { text: string; hasTools?: boolean; purpose?: string; content?: string; calls?: number; finish?: string; failure?: string; usage?: [number, number, number, number] | null; isOpen?: boolean; isRequestLost?: boolean }
const eventsOf = (given: Given[]): TraceEvent[] =>
  given.flatMap(({ text, hasTools = false, purpose = "judgment", content = "", calls = 0, finish = calls > 0 ? "tool_calls" : "stop", failure, usage = [1_000, 800, 200, 150], isOpen = false, isRequestLost = false }, position) => {
    const at = (offset: number) => ({ runId: "run", sequence: position * 2 + offset, timestamp: new Date(Date.UTC(2026, 0, 1) + (position * 2 + offset) * 1_000).toISOString(), links: [] })
    const input = isRequestLost ? null : { instructions: "Compare.", messages: [{ role: "user", content: text }], tools: hasTools ? [{ name: "search" }] : [], outputSchema: {} }
    const [inputTokens, cachedInputTokens, outputTokens, reasoningTokens] = usage ?? []
    const charged = usage && { inputTokens, cachedInputTokens, outputTokens, reasoningTokens, totalTokens: inputTokens! + outputTokens! }
    // A failed connection leaves no output. A reply that was cut off is recorded with what it had written.
    const output = failure && finish !== "length" && calls === 0 ? null : { content, finishReason: finish, toolCalls: Array.from({ length: calls }, (_, id) => ({ id: String(id), name: "search", input: {} })) }
    const started = { ...at(1), name: "call.started", data: { callId: `c${position}`, operation: "model.generate", input, model: { model: "vendor/m", profile: "standard", attempt: 1, purpose } } }
    const ended = { ...at(2), name: "call.ended", data: { callId: `c${position}`, output, failure: failure ? { code: failure, message: "It failed", retryable: true } : null, model: { model: "vendor/m", usage: charged } } }
    return (isOpen ? [started] : [started, ended]) as unknown as TraceEvent[]
  })
const callsFrom = (...given: Given[]) => auditUnit({ seeds: ["a"], ms: 1, events: eventsOf(given) }).calls
const seen = (given: Given) => callsFrom(given).map(({ phase, outcome, isForOneSeed }) => [phase, outcome, isForOneSeed])[0]
const CUT = { finish: "length", failure: "truncated_output" }

describe("what a call was for and how it ended are told apart", () => {
  test("Exploration that calls tools", () => {
    expect(seen({ text: FREE, hasTools: true, calls: 2 })).toEqual([Phase.Exploration, CallOutcome.Success, false])
  })
  test("A final answer in the conversation, and one from a fresh request", () => {
    expect(callsFrom({ text: FREE, hasTools: true, content: '{"results": [{}]}' }, { text: CONCLUDING, content: '{"results": [{}]}' }).map(({ phase, outcome, hasTools }) => [phase, outcome, hasTools])).toEqual([[Phase.Answer, CallOutcome.Success, true], [Phase.Answer, CallOutcome.Success, false]])
  })
  test("A final answer that was cut off stays a final answer, however the request said so", () => {
    expect(seen({ text: CONCLUDING, ...CUT })).toEqual([Phase.Answer, CallOutcome.Truncated, false])
    expect(seen({ text: "The investigation is over. Do not search further.", hasTools: true, ...CUT })).toEqual([Phase.Answer, CallOutcome.Truncated, false])
    expect(seen({ text: "This answer is for S2 alone: give", hasTools: true, failure: "timeout", usage: null })).toEqual([Phase.Answer, CallOutcome.Timeout, true])
  })
  test("An exploration that failed stays exploration", () => {
    const gathering = { text: "Investigate all Seeds with the tools. Give no result yet.", hasTools: true }
    expect(seen({ ...gathering, failure: "timeout", usage: null })).toEqual([Phase.Exploration, CallOutcome.Timeout, false])
    expect(seen({ ...gathering, ...CUT })).toEqual([Phase.Exploration, CallOutcome.Truncated, false])
    // "Nothing more is worth reading" is no answer.
    expect(seen({ ...gathering, content: '{"results": []}' })).toEqual([Phase.Exploration, CallOutcome.Success, false])
    // It did call tools, only not with a valid input.
    expect(seen({ text: FREE, hasTools: true, calls: 6, failure: "malformed_output" })).toEqual([Phase.Exploration, CallOutcome.Invalid, false])
  })
  test("A repair or a plan that failed keeps its purpose", () => {
    expect(seen({ text: CONCLUDING, purpose: "repair", failure: "timeout", usage: null })).toEqual([Phase.Repair, CallOutcome.Timeout, false])
    expect(seen({ text: "Plan", purpose: "planning", failure: "unavailable", usage: null })).toEqual([Phase.Planning, CallOutcome.Provider, false])
  })
  test("With tools at hand and nothing visible, a call that was cut off could have been either, however long it reasoned", () => {
    expect(seen({ text: FREE, hasTools: true, ...CUT, usage: [9_000, 8_000, 22_000, 22_000] })).toEqual([Phase.Either, CallOutcome.Truncated, false])
    expect(seen({ text: FREE, hasTools: true, failure: "timeout", usage: null })).toEqual([Phase.Either, CallOutcome.Timeout, false])
    expect(seen({ text: FREE, hasTools: true, isOpen: true })).toEqual([Phase.Either, CallOutcome.Unfinished, false])
    // A visible beginning of the results settles it.
    expect(seen({ text: FREE, hasTools: true, ...CUT, content: '{\n  "results": [\n    {' })).toEqual([Phase.Answer, CallOutcome.Truncated, false])
  })
  test("Other failures are named as such, and without its request a call has no known phase", () => {
    expect(seen({ text: CONCLUDING, failure: "refused", usage: null })).toEqual([Phase.Answer, CallOutcome.Other, false])
    expect(seen({ text: CONCLUDING, failure: "budget_exhausted", usage: null })).toEqual([Phase.Answer, CallOutcome.Refused, false])
    expect(seen({ text: CONCLUDING, isRequestLost: true })).toEqual([Phase.Unknown, CallOutcome.Success, false])
  })
})

test("What the experiments write into a request is what the classification looks for", async () => {
  const phasesOf = async (name: string) => {
    const events: Given[] = []
    const allowance: RunAllowance = { remaining: () => ({ tokens: 3_000_000, modelCalls: 100 }), startCall: () => true, recordUsage() {} }
    const gateway = {
      async generate({ messages, tools, purpose }: GenerationRequest<unknown>) {
        events.push({ text: String(messages.at(-1)!.content), hasTools: tools.length > 0, purpose, failure: OperationErrorCode.Timeout, usage: null })
        return { type: "output", usage: null, output: { results: [] } }
      },
    } as unknown as ModelGateway
    const request = { instructions: "Compare.", messages: [{ role: "user", content: FREE }], tools: [{ name: "search" }], output: z.unknown(), maxOutputTokens: 1_000, purpose: ModelPurpose.Judgment } as unknown as GenerationRequest<unknown>
    const create = ({ gateway }: { gateway: ModelGateway }) => ({ investigate: (_: unknown, context: ExecutionContext<RunActor>) => gateway.generate(request, context) }) as unknown as Investigator
    const context = { budget: { timeoutMs: 180_000 }, allowance, signal: new AbortController().signal } as unknown as ExecutionContext<RunActor>
    await separate(create, { read: {} as never, gateway }, { name, note() {}, admit() {} } as unknown as Setting, separationOf(name)!, () => {}).investigate({ seeds: ["a", "b", "c"] } as never, context as never)
    return callsFrom(...events).map(({ phase, isForOneSeed }) => [phase, isForOneSeed])
  }
  expect(await phasesOf("gather@money")).toEqual([[Phase.Exploration, false], [Phase.Answer, false]])
  expect(await phasesOf("gather-each-low@money")).toEqual([[Phase.Exploration, false], [Phase.Answer, true], [Phase.Answer, true], [Phase.Answer, true]])
  expect(await phasesOf("together@money")).toEqual([[Phase.Either, false]])
})

describe("the accounts of a run", () => {
  const calls = callsFrom(
    { text: "Plan", purpose: "planning", usage: [1_000, 0, 500, 300] },
    { text: FREE, hasTools: true, calls: 1, usage: [4_000, 1_000, 700, 600] },
    { text: FREE, hasTools: true, ...CUT, usage: [6_000, 5_000, 20_000, 20_000] },
    { text: CONCLUDING, purpose: "repair", failure: "timeout", usage: null },
  )
  test("The phases add up to all that the run used, and a call without usage is counted and not guessed", () => {
    const parts = byPhase(calls, PRICE)
    const whole = spentOn(calls, PRICE)
    expect(Object.fromEntries(PHASES.map(phase => [phase, parts[phase].reasoning]))).toEqual({ planning: 300, exploration: 600, "final answer": 0, repair: 0, "exploration or answer": 20_000, unknown: 0 })
    expect(PHASES.reduce((sum, phase) => sum + parts[phase].cents, 0)).toBeCloseTo(whole.cents, 12)
    expect([whole.calls, whole.withoutUsage, parts[Phase.Repair].withoutUsage, parts[Phase.Repair].cents]).toEqual([4, 1, 1, 0])
  })
  test("Every failure is listed once, by where it happened", () => {
    const failures = failuresIn(calls)
    expect(failures.length).toBe(calls.filter(({ outcome }) => outcome !== CallOutcome.Success).length)
    expect(pathOf(failures, 0)).toBe("exploration or answer: truncated, then repair: timeout")
    expect(pathOf([], 2)).toBe(REFUSED)
    expect(pathOf([], 0)).toBe(NO_FAILURE)
  })
  test("An answer to one Seed fails for that Seed only, and is not taken for a joint one", () => {
    const each = (seed: number, more: Partial<Given> = {}): Given => ({ text: `This answer is for S${seed} alone: give`, hasTools: true, content: '{"results": [{}]}', ...more })
    const own = callsFrom(each(1), each(2, { ...CUT, content: "" }), each(3))
    expect(own.map(({ phase }) => phase)).toEqual([Phase.Answer, Phase.Answer, Phase.Answer])
    expect(failuresIn(own).map(({ role, outcome }) => [role, outcome])).toEqual([["answer to one Seed", CallOutcome.Truncated]])
    expect(failuresIn(callsFrom({ text: CONCLUDING, ...CUT })).map(({ role }) => role)).toEqual(["joint answer"])
  })
})

test("Going beyond an allowance is counted from the exact amounts", () => {
  expect(overspend([115_000, 115_001, 125_001, 40_000], 115_000)).toMatchObject({ runs: 4, over: 2, meanOver: 5_001, maxOver: 10_001, totalOver: 10_002, max: 125_001 })
  expect(overspend([10], 115_000)).toMatchObject({ over: 0, meanOver: 0, maxOver: 0, totalOver: 0 })
})
