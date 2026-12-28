import { expect, test } from "bun:test"
import type { TraceEvent } from "@beliefloop/contracts"
import { auditUnit, CallOutcome, composeRequest, costOf, lossesOf, Observed, Phase, PriceList, similarity, total, Traversal, type UnitAudit } from "../../scripts/audit-investigation-units"
import { checkIdentities, DEFAULT_VERSION, type ExpectationScore, Expected, Finding, loadCorpus, loadLabels, loadScenarios, Outcome, pairKeyOf, Rigor, runIdOf, type RunRecord, Trial } from "../../evals/investigator/evaluation"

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

test("a run is split into its phases, with retries, unknown usage and what a request sends again", () => {
  const { calls, ending } = auditUnit({ seeds: ["a", "b"], ms: 5, events: recorded() })
  expect(calls.map(({ phase, outcome, hasTools, isRetry }) => [phase, outcome, hasTools, isRetry])).toEqual([
    [Phase.Planning, CallOutcome.Provider, false, false], [Phase.Planning, CallOutcome.Success, false, true], [Phase.Exploration, CallOutcome.Success, true, false], [Phase.Answer, CallOutcome.Success, true, false], [Phase.Repair, CallOutcome.Success, false, false],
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
type Reach = "none" | "retrieved" | "opened" | "visible" | "adopted" | "unrecorded"
const stages = (reached: Reach): Stages => {
  const at = ["none", "retrieved", "opened", "visible", "adopted"].indexOf(reached === "unrecorded" ? "opened" : reached)
  return { retrieved: at > 0, retrievedBy: null, opened: at > 1, openedBy: null, askedAgain: false, visible: reached === "unrecorded" ? null : at > 2, forItsSeeds: null, adopted: at > 3 }
}
// Evidence is given as `name: how far it got`. A path names some of it.
type Path = Partial<Record<"link" | "consequence" | "stated_by", string[]>>
const lossesFor = (reached: Record<string, Reach | [Reach, "helpful"]>, { path, units = [unit(null)], ...changes }: { path?: Path; units?: UnitAudit[]; outcome?: Outcome; trial?: Trial; relationship?: string; finding?: Finding } = {}) => {
  const entries = Object.entries(reached).map(([id, at]) => ({ id, need: Array.isArray(at) ? "helpful" : "required", stages: stages(Array.isArray(at) ? at[0] : at) }))
  const { relationship = "stated", finding = Finding.Missed, outcome = Outcome.Fail, trial = Trial.Wrong } = changes
  const score = { expected: Expected.Ask, outcome, trial, association: path ? { relationship, finding, rigor: Rigor.Reader, notes: [] } : null, evidence: entries.map(entry => ({ ...entry, role: "rule" })) } as unknown as ExpectationScore
  const expectation = {
    evidence: entries.map(({ id, need }) => ({ id, role: "rule", any: [id], need, why: "" })),
    ...(path && { association: { relationship, link: [], consequence: [], stated_by: [], question: "", unsupported: [""], ...path } }),
  } as unknown as Parameters<typeof lossesOf>[2]
  return lossesOf(score, units, expectation)
}
const unit = (limit: string | null, unanswered = 0, failed = false) => ({ calls: [{ phase: Phase.Answer, failed }], ending: { termination: "answered", limit, rounds: 1 }, retrieval: { searches: 2, unansweredSearches: unanswered } }) as unknown as UnitAudit

test("a miss is described by the last stage that the evidence reached, several observations can hold and a met expectation has none", () => {
  const observed = (...args: Parameters<typeof lossesFor>) => lossesFor(...args).observed
  expect(observed({ a: "none" }, { outcome: Outcome.Pass, units: [unit("tokens")] })).toEqual([])
  expect(observed({ a: "none" })).toEqual([Observed.NotReturned])
  expect(observed({ a: "none" }, { units: [unit(null, 2)] })).toEqual([Observed.Unavailable])
  expect(observed({ a: "retrieved", b: "opened", c: "visible" }, { units: [unit("tokens")] })).toEqual([Observed.NotOpened, Observed.NotShown, Observed.NotCited, Observed.Limit])
  expect(observed({ a: "unrecorded" })).toEqual([Observed.StageUnknown])
  // A stall is no budget that ran out.
  expect(observed({ a: "visible" }, { units: [unit("stalled")] })).toEqual([Observed.NotCited])
  // An answer that was cut off says nothing about how the evidence was read.
  expect(observed({ a: "visible" }, { units: [unit(null, 0, true)] })).toEqual([Observed.AnswerLost])
})

test("the audit never says that the reasoning was wrong: cited evidence, a missing citation and shown evidence are told apart", () => {
  // A question that rests on everything it should have seen. Whether it was needless is for a reader.
  expect(lossesFor({ a: "adopted" }).observed).toEqual([Observed.AllCited])
  expect(lossesFor({ a: "adopted", b: "visible" }, { outcome: Outcome.Partial, trial: Trial.Right }).observed).toEqual([Observed.NotCited, Observed.Citation])
  expect(lossesFor({ a: "visible" }).observed).toEqual([Observed.NotCited])
  for (const text of Object.values(Observed)) expect(text).not.toMatch(/wrong|misread|reasoning|failed/)
})

const PATH = { link: ["bridge"], consequence: ["next"], stated_by: ["bridge"] }

test("an intermediate that was returned and never opened is no path that stopped after it", () => {
  // The recorded case: the door was returned and not opened, and another record of the case was cited.
  const { observed, traversal } = lossesFor({ bridge: "retrieved", next: "none", other: ["adopted", "helpful"] }, { path: { ...PATH, stated_by: [] }, relationship: "missing" })
  expect(traversal).toBe(Traversal.Before)
  expect(observed).toEqual([Observed.NotStated, Observed.NotReturned, Observed.NotOpened])
})

test("an unrelated visible record proves nothing about a path", () => {
  expect(lossesFor({ bridge: "none", next: "none", other: "visible" }, { path: PATH })).toMatchObject({ traversal: Traversal.Before, observed: [Observed.NotReturned, Observed.NotCited] })
})

test("a path stopped after its intermediate only if the model saw that intermediate and no search returned the next step", () => {
  expect(lossesFor({ bridge: "visible", next: "none" }, { path: PATH })).toMatchObject({ traversal: Traversal.Stopped, observed: [Observed.NotReturned, Observed.NextNotReturned, Observed.NotCited] })
  expect(lossesFor({ bridge: "adopted", next: "none" }, { path: PATH }).traversal).toBe(Traversal.Stopped)
  expect(lossesFor({ bridge: "visible", next: "retrieved" }, { path: PATH }).traversal).toBe(Traversal.Returned)
})

test("with several alternative intermediates, one that was shown is enough, and none is needed twice", () => {
  const path = { link: ["left", "right"], consequence: ["next"], stated_by: ["left"] }
  expect(lossesFor({ left: "none", right: "visible", next: "none" }, { path }).traversal).toBe(Traversal.Stopped)
  expect(lossesFor({ left: "retrieved", right: "opened", next: "none" }, { path }).traversal).toBe(Traversal.Before)
  // Either of two next steps continues the path.
  expect(lossesFor({ left: "visible", next: "none", later: "retrieved" }, { path: { ...path, consequence: ["next", "later"] } }).traversal).toBe(Traversal.Returned)
})

test("where labels or the record do not prove a stop, the path stays unknown", () => {
  const none = lossesFor({ bridge: "visible", next: "none" })
  expect([none.traversal, none.observed.includes(Observed.NextNotReturned)]).toEqual([null, false])
  // The record does not say whether the model saw the intermediate.
  expect(lossesFor({ bridge: "unrecorded", next: "none" }, { path: PATH }).traversal).toBe(Traversal.Unknown)
  // A separate record states the relationship and was not shown. The labels do not say which of the two comes first.
  const apart = lossesFor({ bridge: "visible", stating: ["none", "helpful"], next: "none" }, { path: { ...PATH, stated_by: ["stating"] } })
  expect([apart.traversal, apart.observed.includes(Observed.NextNotReturned)]).toEqual([Traversal.Unknown, false])
  // The labels name no evidence for the next step, or no projection could answer.
  expect(lossesFor({ bridge: "visible" }, { path: PATH }).traversal).toBe(Traversal.Unknown)
  expect(lossesFor({ bridge: "visible", next: "none" }, { path: PATH, units: [unit(null, 2)] }).traversal).toBe(Traversal.Unknown)
})

const run = (changes: Partial<RunRecord> = {}) =>
  ({ batch: "b1", investigator: "real", configuration: "all", limits: { tokensForOneSeed: 1, tokensForManySeeds: 2, modelCalls: 3, timeoutMs: 4 }, seeds: "all", mode: "grouped", scenario: "case", repeat: 0, ...changes }) as RunRecord

test("a resumed run keeps its own identity, a repeated one is refused, and history is never paired", () => {
  const [first, resumed] = [run(), run({ batch: "b2" })]
  expect(runIdOf(first)).not.toBe(runIdOf(resumed))
  expect([pairKeyOf(first), pairKeyOf(resumed)]).toEqual([null, null])
  expect(() => checkIdentities([first, resumed, run({ repeat: 1 }), run({ mode: "solo" })])).not.toThrow()
  expect(() => checkIdentities([first, run()])).toThrow("recorded more than once")
})

test("runs of two arms are a pair by case and repetition, and a resumed arm cannot take a place twice", () => {
  const armed = (arm: string, changes: Partial<RunRecord> = {}) => run({ batch: `${arm}1`, comparison: { experiment: "grouping", arm }, ...changes })
  expect(pairKeyOf(armed("A"))).toBe(pairKeyOf(armed("B", { mode: "solo" }))!)
  expect(pairKeyOf(armed("A"))).not.toBe(pairKeyOf(armed("B", { repeat: 1 })))
  expect(() => checkIdentities([armed("A"), armed("B"), armed("A", { batch: "A2", repeat: 1 })])).not.toThrow()
  expect(() => checkIdentities([armed("A"), armed("A", { batch: "A2" })])).toThrow("--first-repeat")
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
  const { cases } = (await Bun.file(new URL("../../evals/investigator/suite.json", import.meta.url)).json()) as { cases: { scenario: string; split: string; open_labels?: { topic: string }[] }[] }
  expect(cases.map(({ scenario }) => scenario).toSorted()).toEqual(after.map(({ id }) => id).toSorted())
  for (const { split } of cases) expect(["development", "historical regression"]).toContain(split)
  for (const { scenario, open_labels = [] } of cases) for (const { topic } of open_labels) expect(labels.expectationsOf(scenario).map(expectation => expectation.topic)).toContain(topic)
})
