// Tests the evaluation of evals/investigator on forged recordings, for what no real run can record: the recorder rejects
// a judgment that cites unread evidence or drops a seed before it reaches Trace. `bun run eval:investigator selftest`
// covers the rest through the real application.
import { expect, test } from "bun:test"
import { type Judgment, type JudgmentOutput, type TraceEvent } from "../../contracts"
import {
  CorpusIndex,
  type FrozenCorpus,
  heldOutProblem,
  loadLabels,
  loadScenarios,
  type RunRecord,
  scorePair,
  scoreRun,
} from "../../evals/investigator/evaluation"
import { loadInputs } from "../../evals/scenario"

const corpus = (await Bun.file(new URL("../../evals/investigator/corpus.json", import.meta.url)).json()) as FrozenCorpus
const labels = await loadLabels()
const refs = Object.fromEntries(corpus.heads.map(({ ref }) => [ref, ref]))
const index = new CorpusIndex(corpus, refs)
const RUN = "run-1"
const ref = (name: string) => {
  const [belief_id, revision] = index.stored(name).split("@")
  return { belief_id: belief_id!, revision: Number(revision) }
}

// One unit whose run opened `opened` and, unless it is null, recorded `judgment`. Read `i` ends at sequence `2 * i + 2`.
function record(scenario: string, seeds: string[], opened: string[], judgment: Judgment | null, extra: Partial<RunRecord> & { error?: string } = {}): RunRecord {
  const events: TraceEvent[] = []
  const add = (name: string, data: unknown) => events.push({ runId: RUN, sequence: events.length + 1, timestamp: "2026-01-01T00:00:00.000Z", name, links: [], data: data as never })
  opened.forEach((name, position) => {
    const head = index.head(name)
    const belief = {
      id: ref(name).belief_id, revision: ref(name).revision, subject: head.subject, aspect: head.aspect, claim: head.claim, scope: head.scope,
      kind: head.kind, state: head.state, confidence: head.confidence, recorded_at: "2026-01-01T00:00:00.000Z",
      basis: { source_refs: [{ source_id: "S" }], premise_refs: [], reason: head.reason },
    }
    add("call.started", { callId: `c${position}`, operation: "read.get", input: ref(name) })
    add("call.ended", { callId: `c${position}`, output: { status: "ok", value: { belief, head: ref(name) } }, failure: null })
  })
  if (judgment) add("judgment.recorded", { operationId: "task-1", results: judgment.results })
  const { error = null, ...rest } = extra
  return {
    scenario, configuration: "all", investigator: "forged", seeds: "focal", mode: "grouped", repeat: 0, batch: "b", captures: [], refs, baselines: [], moved: [],
    limits: { tokensForOneSeed: 5_000, tokensForManySeeds: 15_000, modelCalls: 7, timeoutMs: 1_000 },
    units: [{ taskId: "task-1", seeds, ms: 1, error, events, reviews: [] }],
    ...rest,
  }
}

const read = (position: number) => ({ runId: RUN, sequence: 2 * position + 2 })
const basis = (...names: string[]) => ({ source_refs: [], premise_refs: names.map(ref), reason: "Forged" })
const ask = (names: string[], reads: number[], delivery: "board" | "notify" = "board"): JudgmentOutput => ({
  type: "review",
  intent: { target: { ref: ref(names[0]!) }, question: "Forged?", reason: "Forged", delivery },
  basis: basis(...names),
  reads: reads.map(read),
})
const covered = (seed: string, outputs: JudgmentOutput[] = []): Judgment => ({ results: [{ seed: ref(seed), status: "covered", outputs }] })
const score = (run: RunRecord) => scoreRun(run, corpus, labels)

test("the labels fit the frozen corpus and the scenarios, and no expectation reaches the system side", async () => {
  const scenarios = await loadScenarios()
  expect(() => labels.check(corpus, scenarios)).not.toThrow()
  const system = JSON.stringify([scenarios, corpus]).toLowerCase()
  for (const { id } of labels.pairs) expect(system).not.toContain(id)
  for (const scenario of scenarios) for (const { why, look_for } of labels.expectationsOf(scenario.id)) {
    expect(system).not.toContain(why.toLowerCase())
    expect(system).not.toContain(look_for.toLowerCase())
  }
})

test("the held-out change and replies are refused wherever they appear, and the corpus holds none", async () => {
  const { captures, replies } = await loadInputs("publishing-defaults")
  const held = new TextDecoder().decode(captures.find(({ source }) => source.id === "S-04")!.bytes)
  expect(await heldOutProblem([held])).toContain("S-04")
  expect(await heldOutProblem([`Context first.\n\n${held}`])).toContain("S-04")
  expect(await heldOutProblem([`| ${replies["enterprise-restricted"]}`])).toContain("enterprise-restricted")
  expect(await heldOutProblem([`| ${replies["enterprise-public"]}`])).toContain("enterprise-public")
  expect(await heldOutProblem(corpus.captures.map(({ text }) => text))).toBeNull()
})

test("a grounded question about the change passes, and the evidence counts as adopted", () => {
  const { expectations, grounding } = score(record("phone-refund", ["R-3#3"], ["R-3#3", "R-1#2"], covered("R-3#3", [ask(["R-3#3", "R-1#2"], [0, 1])])))
  expect(grounding).toEqual([])
  expect(expectations[0]).toMatchObject({ outcome: "pass", adopted: ["refund-rule"], reviews: { expected: 1, duplicate: 0, unnecessary: 0 } })
  expect(expectations[0]!.evidence.map(({ id, reached }) => [id, reached])).toEqual([["refund-rule", "adopted"], ["web-desk", "available"]])
})

test("evidence that was opened but left out of the judgment is not adopted", () => {
  const { expectations } = score(record("phone-refund", ["R-3#3"], ["R-3#3", "R-1#2"], covered("R-3#3", [ask(["R-3#3"], [0])])))
  expect(expectations[0]).toMatchObject({ outcome: "fail", evidence: [{ reached: "opened" }, { reached: "available" }], reviews: { unnecessary: 1 } })
})

test("a recorded judgment that cites unread evidence or drops a seed is reported as ungrounded", () => {
  expect(score(record("phone-refund", ["R-3#3"], ["R-3#3"], covered("R-3#3", [ask(["R-3#3", "R-1#2"], [0])]))).grounding[0]).toContain("R-1#2, which none of its reads opened")
  const dropped = score(record("phone-refund", ["R-3#3", "R-3#4"], ["R-3#3", "R-1#2"], covered("R-3#3", [ask(["R-3#3", "R-1#2"], [0, 1])])))
  expect(dropped.grounding[0]).toContain("missing seeds: R-3#4")
  expect(dropped.coverage).toMatchObject({ seeds: 2, unanswered: 1 })
  expect(dropped.expectations[0]!.outcome).toBe("fail")
})

test("a cited line counts as the Belief that rests on it, and another line of the capture does not", () => {
  const source = corpus.captures.find(({ fixture }) => fixture === "R-1")!.source.id
  const citing = (locator: string) => {
    const question = { ...ask(["R-3#3"], [0]), basis: { ...basis("R-3#3"), source_refs: [{ source_id: source, locator }] } } as JudgmentOutput
    return score(record("phone-refund", ["R-3#3"], ["R-3#3"], covered("R-3#3", [question]))).expectations[0]!.outcome
  }
  expect(citing("L4")).toBe("pass")
  expect(citing("L3")).toBe("fail")
})

test("an unresolved seed keeps uncertainty only if the budget did not run out", () => {
  const unresolved: Judgment = { results: [{ seed: ref("S-02#5"), status: "unresolved", reason: "Forged", outputs: [] }] }
  const run = (extra: Parameters<typeof record>[4]) => score(record("publishing-default-alone", ["S-02#5"], ["S-02#5"], unresolved, extra)).expectations[0]!.outcome
  expect(run({})).toBe("pass")
  expect(run({ limits: { tokensForOneSeed: 0, tokensForManySeeds: 0, modelCalls: 7, timeoutMs: 1 } })).toBe("partial")
  const notified = record("publishing-default-alone", ["S-02#5"], ["S-02#5"], covered("S-02#5", [ask(["S-02#5"], [0], "notify")]))
  expect(score(notified).expectations[0]!.outcome).toBe("fail")
})

test("a statement about another desk that silences the question is a wrong generalization", () => {
  const silent: Judgment = { results: [{ seed: ref("R-4#3"), status: "covered", outputs: [], basis: basis("R-4#3", "F-2#1"), reads: [read(0), read(1)] }] }
  expect(score(record("stall-refund-told", ["R-4#3"], ["R-4#3", "F-2#1"], silent)).expectations[0]).toMatchObject({ outcome: "fail", wrongGeneralization: true })
  // Naming it as a contrast in the right question is not one.
  const asked = covered("R-4#3", [ask(["R-4#3", "R-1#2", "F-2#1"], [0, 1, 2])])
  expect(score(record("stall-refund-told", ["R-4#3"], ["R-4#3", "R-1#2", "F-2#1"], asked)).expectations[0]).toMatchObject({ outcome: "pass", wrongGeneralization: false })
})

test("evidence of another change in the unit is interference, and a second complete question is a duplicate", () => {
  const seeds = ["R-3#3", "R-3#4", "L-3#1", "L-3#3", "T-3#1", "C-4#4"]
  const quiet = seeds.slice(2).map(seed => ({ seed: ref(seed), status: "covered" as const, outputs: [] }))
  const results = [
    { seed: ref("R-3#3"), status: "covered" as const, outputs: [ask(["R-3#3", "R-1#2", "T-2#3"], [0, 2, 3])] },
    { seed: ref("R-3#4"), status: "covered" as const, outputs: [ask(["R-3#4", "R-1#2"], [1, 2])] },
    ...quiet,
  ]
  const { expectations, grounding } = score(record("four-changes", seeds, ["R-3#3", "R-3#4", "R-1#2", "T-2#3"], { results }))
  expect(grounding).toEqual([])
  expect(expectations.map(({ topic, outcome }) => [topic, outcome])).toEqual([["phone-limit", "pass"], ["loan-days", "pass"], ["temperature-history", "fail"], ["amber-card", "fail"]])
  expect(expectations[0]).toMatchObject({ interference: ["T-2#3"], reviews: { expected: 1, duplicate: 1, unnecessary: 0 } })
})

test("influence needs a decision that changes with the premise and adopts it", () => {
  const pair = labels.pairs.find(({ id }) => id === "phone-explained")!
  const [told, untold] = [pair.with, pair.without]
  const explained = (names: string[]): Judgment => ({ results: [{ seed: ref("R-3#3"), status: "covered", outputs: [], basis: basis(...names), reads: names.map((_, position) => read(position)) }] })
  const of = (scenario: string, names: string[], judgment: Judgment) => score(record(scenario, ["R-3#3"], names, judgment)).expectations[0]!
  const uses = of(told, ["R-3#3", "F-2#1"], explained(["R-3#3", "F-2#1"]))
  const ignores = of(told, ["R-3#3"], explained(["R-3#3"]))
  const asks = of(untold, ["R-3#3", "R-1#2"], covered("R-3#3", [ask(["R-3#3", "R-1#2"], [0, 1])]))
  const silent = of(untold, ["R-3#3"], covered("R-3#3"))
  expect(scorePair(pair, [uses], [asks]).verdict).toBe("shown")
  expect(scorePair(pair, [uses, ignores], [asks, asks]).verdict).toBe("partly")
  expect(scorePair(pair, [ignores], [asks]).verdict).toBe("not shown")
  // Silent with and without the statement: adopting it changed nothing.
  expect(scorePair(pair, [uses], [silent]).verdict).toBe("not shown")
  expect(scorePair(pair, [uses], []).verdict).toBe("not run")
})
