import { expect, test } from "bun:test"
import type { TraceEvent } from "../../contracts"
import { auditUnit, composeRequest, costOf, Loss, lossesOf, Operation, PriceList, similarity, total, type UnitAudit } from "../../scripts/audit-investigation-units"
import { DEFAULT_VERSION, type ExpectationScore, Expected, Finding, loadCorpus, loadLabels, loadScenarios, Outcome, Rigor } from "../../evals/investigator/evaluation"

const record = (key: string, claim = "Amber opens the corridor.") => ({ key, subject: "Amber", aspect: "doors", claim, scope: "doors.md", for: ["S1"] })
const line = (value: unknown) => JSON.stringify(value)
const prompt = `Seeds:\n${line(record("S1"))}\n\nOpened so far:\n${line(record("B1"))}\n${line({ key: "F1", source: "D1", text: "L1| Amber" })}\n\nSearched so far: ["amber"]\n\nAnswer.`
const user = { role: "user" as const, content: prompt }
const called = { role: "assistant" as const, content: "", toolCalls: [{ id: "1", name: "search", input: { text: "corridor" } }] }
const returned = { role: "tool" as const, content: { hits: ["B1", "B2"], records: [record("B2", "Nobody enters the corridor untrained.")] } }
const TOOLS = [{ name: "search", description: "Searches" }]
const request = (messages: unknown[], tools: unknown[] = TOOLS) => ({ instructions: "Compare.", messages, tools, outputSchema: { type: "object" } })

test("every character of a request lands in exactly one part, and records are found in prompts and in tool results", () => {
  const { parts, records } = composeRequest(request([user, called, returned]) as Parameters<typeof composeRequest>[0])
  expect(total(parts)).toBe("Compare.".length + line(TOOLS).length + line({ type: "object" }).length + prompt.length + line(called.toolCalls).length + line(returned.content).length)
  expect(records.map(({ key }) => key)).toEqual(["S1", "B1", "F1", "B2"])
  expect(parts["source text"]).toBe("L1| Amber".length)
  expect(parts["hit lists"]).toBe(line(["B1", "B2"]).length)
  expect(parts["record scope"]).toBe("doors.md".length * 2)
  for (const size of Object.values(parts)) expect(size).toBeGreaterThanOrEqual(0)
})

// A run with a plan, one round, an answer in the same conversation and a repair. A second answer would come from a fresh request.
function recorded(): TraceEvent[] {
  const events: TraceEvent[] = []
  let calls = 0
  const add = (name: string, data: unknown) => events.push({ runId: "run", sequence: events.length + 1, timestamp: new Date(Date.UTC(2026, 0, 1) + events.length * 1_000).toISOString(), name, links: [], data: data as never })
  const call = (operation: string, input: unknown, output: unknown, model?: { purpose: string; usage: [number, number, number, number] | null; attempt?: number; failure?: boolean }) => {
    const callId = `c${++calls}`
    add("call.started", { callId, operation, input, ...(model && { model: { model: "vendor/m", profile: "standard", attempt: model.attempt ?? 1, purpose: model.purpose } }) })
    const [inputTokens, cachedInputTokens, outputTokens, reasoningTokens] = model?.usage ?? []
    const usage = model?.usage ? { inputTokens, cachedInputTokens, outputTokens, reasoningTokens, totalTokens: inputTokens! + outputTokens! } : null
    add("call.ended", { callId, output: model?.failure ? null : output, failure: model?.failure ? { code: "unavailable", message: "Down", retryable: true } : null, ...(model && { model: { model: "vendor/m", usage } }) })
  }
  const step = (origin: string, input: unknown, opened: string[], gained = true) =>
    call("investigation.retrieve", { origin, round: 0, tool: "search", seeds: ["S1"], input }, { status: "ok", gained, hits: [], opened, reads: [], notes: [] })
  const search = (text: string, ids: string[]) => call("read.search", { text }, { hits: ids.map(belief_id => ({ belief_id })), contributions: [{ status: "ready" }] })
  search("amber card", ["b1"])
  step("initial", { queries: ["amber card"] }, ["B1"])
  call("model.generate", request([user], []), { finishReason: "stop", content: "{}" }, { purpose: "planning", usage: [100, 0, 50, 40], failure: true })
  call("model.generate", request([user], []), { finishReason: "stop", content: "{}" }, { purpose: "planning", usage: [100, 80, 50, 40], attempt: 2 })
  search("Amber, card!", ["b1", "b2"])
  step("plan", { queries: ["Amber, card!"] }, ["B1"], false)
  call("model.generate", request([user]), { finishReason: "tool_calls", content: "", toolCalls: called.toolCalls }, { purpose: "judgment", usage: [1_000, 0, 10, 5] })
  step("agent", { text: "corridor" }, ["B2"])
  call("model.generate", request([user, called, returned]), { finishReason: "stop", content: "{}" }, { purpose: "judgment", usage: [1_200, 1_000, 500, 400] })
  call("model.generate", request([user], []), { finishReason: "stop", content: "{}" }, { purpose: "repair", usage: null })
  call("investigation.outcome", { termination: "answered", limit: "tokens", rounds: 1, repaired: null }, {
    seeds: [{ key: "S1", status: "covered", comparison: "different", evidence: [{ key: "B1", belief: { belief_id: "b1" }, use: "omitted" }, { key: "B2", belief: { belief_id: "b2" }, use: "adopted" }] }, { key: "S2", status: "unresolved", comparison: null, evidence: [{ key: "B1", belief: { belief_id: "b1" }, use: "omitted" }] }],
  })
  return events
}

test("a run is split into its operations, with retries, unknown usage and what a request sends again", () => {
  const { calls, ending } = auditUnit({ seeds: ["a", "b"], ms: 5, events: recorded() })
  expect(calls.map(({ operation, isRetry, failed }) => [operation, isRetry, failed])).toEqual([
    [Operation.Unfinished, false, true], [Operation.Planning, true, false], [Operation.Exploration, false, false], [Operation.AnswerInConversation, false, false], [Operation.Repair, false, false],
  ])
  expect(calls.at(-1)!.usage).toBeNull()
  // The second round resends the whole first one. A request with other tools starts anew.
  expect(calls.map(({ resentChars, parts }) => resentChars === 0 ? 0 : total(parts!) - resentChars)).toEqual([0, 0, 0, line(called.toolCalls).length + line(returned.content).length, 0])
  expect(calls[2]!.resentChars).toBe(0)
  expect(ending).toEqual({ termination: "answered", limit: "tokens", rounds: 1 })
})

test("retrieval counts repetition, and the evidence says what was shown, shared and adopted", () => {
  const { retrieval, evidence, origins, adoptedBeliefs, verdicts } = auditUnit({ seeds: ["a", "b"], ms: 5, events: recorded() })
  expect(retrieval).toMatchObject({
    steps: 3, stepsWithoutGain: 1, stepsByOrigin: { initial: 1, plan: 1, agent: 1 }, queries: 3, distinctQueries: 2, nearDuplicateQueries: 1,
    searches: 2, unansweredSearches: 0, hits: 3, uniqueCandidates: 2, repeatedHits: 1, searchMs: 2_000,
  })
  expect(evidence).toMatchObject({ shown: 3, adopted: 1, shared: 1 })
  expect(Object.fromEntries(origins.opened)).toEqual({ b1: "initial", b2: "agent" })
  expect(verdicts).toEqual(["covered, different", "unresolved"])
  expect([...adoptedBeliefs]).toEqual(["b2"])
  expect(evidence.cumulativeChars).toBeGreaterThan(evidence.distinctChars)
})

test("similarity compares words alone", () => {
  expect(similarity("The amber card", "card, AMBER the")).toBe(1)
  expect(similarity("amber card", "seat gateway")).toBe(0)
  expect(similarity("amber card door", "amber card roof")).toBe(0.5)
})

test("reasoning is not added to the output it is part of, and an unknown cached count has no cost", async () => {
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 600_000, outputTokens: 100_000, reasoningTokens: 90_000, totalTokens: 1_100_000 }
  const price = { cachedInput: 1, uncachedInput: 10, output: 100 }
  expect(costOf(usage, price)).toEqual({ cachedInput: 0.6, uncachedInput: 4, output: 10 })
  expect(costOf({ ...usage, cachedInputTokens: null }, price)).toBeNull()
  expect(() => PriceList.parse({})).toThrow()
  const listed = PriceList.parse(await Bun.file(new URL("../../evals/investigator/prices.json", import.meta.url)).json())
  expect(Object.keys(listed.models)).toEqual(["deepseek/deepseek-flash"])
})

type Stages = ExpectationScore["evidence"][number]["stages"]
const stages = (reached: "none" | "retrieved" | "opened" | "visible" | "adopted"): Stages => {
  const at = ["none", "retrieved", "opened", "visible", "adopted"].indexOf(reached)
  return { retrieved: at > 0, retrievedBy: null, opened: at > 1, openedBy: null, askedAgain: false, visible: at > 2, forItsSeeds: null, adopted: at > 3 }
}
const scored = (outcome: Outcome, reached: Parameters<typeof stages>[0][], association: Partial<ExpectationScore["association"]> | null = null) =>
  ({ expected: Expected.Ask, outcome, association: association && { relationship: "stated", rigor: Rigor.Reader, notes: [], ...association }, evidence: reached.map((stage, position) => ({ id: `e${position}`, role: "rule", need: "required", stages: stages(stage) })) }) as unknown as ExpectationScore
const unit = (limit: string | null, unanswered = 0, failed = false) => ({ calls: [{ operation: Operation.Unfinished, failed }], ending: { termination: "answered", limit, rounds: 1 }, retrieval: { searches: 2, unansweredSearches: unanswered } }) as unknown as UnitAudit

test("a loss is named from the last stage that the evidence reached, several can hold and a met expectation has none", () => {
  const factors = (...args: [ExpectationScore, UnitAudit]) => lossesOf(args[0], [args[1]]).factors
  expect(factors(scored(Outcome.Pass, ["none"]), unit("tokens"))).toEqual([])
  expect(factors(scored(Outcome.Fail, ["none"]), unit(null))).toEqual([Loss.NotRetrieved])
  expect(factors(scored(Outcome.Fail, ["none"]), unit(null, 2))).toEqual([Loss.Unavailable])
  expect(factors(scored(Outcome.Fail, ["retrieved", "opened", "visible"]), unit("tokens"))).toEqual([Loss.NotOpened, Loss.NotShown, Loss.NotUsed, Loss.Budget])
  // A needless question that rests on everything it should have seen.
  expect(factors(scored(Outcome.Fail, ["adopted"]), unit(null))).toEqual([Loss.NotUsed])
  // An answer that was cut off says nothing about how the evidence was read.
  expect(factors(scored(Outcome.Fail, ["visible"]), unit(null, 0, true))).toEqual([Loss.Budget])
  // A stall is no budget that ran out.
  expect(factors(scored(Outcome.Fail, ["visible"]), unit("stalled"))).toEqual([Loss.NotUsed])
})

test("a missing next hop after a shown intermediate, and a relationship that no record states, are factors of their own", () => {
  const factors = (score: ExpectationScore) => lossesOf(score, [unit(null)]).factors
  expect(factors(scored(Outcome.Fail, ["visible", "none"], { finding: Finding.Missed }))).toEqual([Loss.NotRetrieved, Loss.NotExpanded, Loss.NotUsed])
  expect(factors(scored(Outcome.Fail, ["visible"], { finding: Finding.Missed, relationship: "missing" }))).toEqual([Loss.Absent, Loss.NotUsed])
})

test("version 3 only adds, its labels fit its corpus, and the suite names every case once and no holdout", async () => {
  expect(DEFAULT_VERSION).toBe(2)
  const [before, after, corpus, labels] = [await loadScenarios(2), await loadScenarios(3), await loadCorpus(3), await loadLabels(3)]
  expect(after.slice(0, before.length)).toEqual(before)
  expect(() => labels.check(corpus, after)).not.toThrow()
  const added = after.slice(before.length)
  const system = JSON.stringify([added, corpus]).toLowerCase()
  for (const { id } of added) for (const { why, look_for } of labels.expectationsOf(id)) for (const text of [why, look_for]) expect(system).not.toContain(text.toLowerCase())
  for (const { captures, heads } of [corpus]) for (const { evidence } of heads) for (const { fixture, locator, cited } of evidence) {
    if (!fixture.startsWith("P-")) continue
    expect(captures.find(capture => capture.fixture === fixture)!.text.split("\n")[Number(locator!.slice(1)) - 1]).toBe(cited)
  }
  const { cases } = (await Bun.file(new URL("../../evals/investigator/suite.json", import.meta.url)).json()) as { cases: { scenario: string; split: string }[] }
  expect(cases.map(({ scenario }) => scenario).toSorted()).toEqual(after.map(({ id }) => id).toSorted())
  for (const { split } of cases) expect(["development", "historical regression"]).toContain(split)
})
