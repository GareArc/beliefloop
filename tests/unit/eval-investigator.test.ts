// Tests the evaluation of evals/investigator on forged recordings, for what no real run can record: the recorder rejects
// a judgment that cites unread evidence or drops a seed before it reaches Trace. `bun run eval:investigator selftest`
// covers the rest through the real application.
import { expect, test } from "bun:test"
import { BeliefDraft, Judgment, type JudgmentOutput, type TraceEvent } from "../../contracts"
import {
  claimsAbsence,
  CorpusIndex,
  heldOutProblem,
  loadCorpus,
  loadLabels,
  loadScenarios,
  type ExpectationScore,
  type RunRecord,
  scoreRun,
} from "../../evals/investigator/evaluation"
import { scorePair } from "../../scripts/eval-investigator-pairs"
import { report } from "../../scripts/eval-investigator-report"
import { loadInputs } from "../../evals/scenario"
import { currentDraft, currentQuestion } from "../../scripts/joint-corpus"

const corpus = await loadCorpus(2)
const labels = await loadLabels(1)
const latest = await loadLabels(2)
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
const ask = (names: string[], reads: number[], delivery: "board" | "notify" = "board", question = "Forged?") => ({
  type: "review",
  intent: { target: { ref: ref(names[0]!) }, question, reason: "Forged", delivery },
  basis: basis(...names),
  reads: reads.map(read),
}) satisfies JudgmentOutput
const covered = (seed: string, outputs: JudgmentOutput[] = []): Judgment => ({ results: [{ seed: ref(seed), status: "covered", outputs }] })
const score = (run: RunRecord, version = labels) => scoreRun(run, corpus, version)
const infer = (names: string[], claim: string, confidence: "low" | "high" = "high"): JudgmentOutput => ({
  type: "inferred",
  draft: currentDraft({ kind: "inferred", state: "held", confidence, subject: "Forged", aspect: "Forged", claim, scope: "Forged", basis: basis(...names) }),
  reads: names.map((_, position) => read(position)),
})
// The score of a run that opened exactly what its one decision about `names[0]` adopts.
const decide = (scenario: string, names: string[], outputs: JudgmentOutput[], version = labels) =>
  score(record(scenario, [names[0]!], names, covered(names[0]!, outputs)), version).expectations[0]!
const asking = (scenario: string, names: string[], version = labels, question?: string) => decide(scenario, names, [ask(names, names.map((_, position) => position), "board", question)], version)
const silentWith = (scenario: string, names: string[], version = labels) =>
  score(record(scenario, [names[0]!], names, { results: [{ seed: ref(names[0]!), status: "covered", outputs: [], basis: basis(...names), reads: names.map((_, position) => read(position)) }] }), version).expectations[0]!
const failing = (scenario: string, seed: string) => score(record(scenario, [seed], [seed], null, { error: "timeout: Forged" })).expectations[0]!
const pairOf = (id: string) => labels.pairs.find(pair => pair.id === id)!

test("the labels fit the frozen corpus and the scenarios, and no expectation reaches the system side", async () => {
  const scenarios = await loadScenarios(2)
  expect(() => latest.check(corpus, scenarios)).not.toThrow()
  const system = JSON.stringify([scenarios, corpus]).toLowerCase()
  for (const { id } of latest.pairs) expect(system).not.toContain(id)
  for (const scenario of scenarios) for (const { why, look_for } of latest.expectationsOf(scenario.id)) {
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

test("version 1 is frozen, and version 2 only adds to it", async () => {
  const frozen = {
    "corpus.json": "ff6f045505d566174a683f5dc004ddb7df611f42e72e07ead79d50488c333c31",
    "inputs.json": "65c54542999c9c540bb866c71229cd6a47fe98964f22c02e8728bda750f40777",
    "labels.json": "437034105e368aca9accbd013c944ed8736647f8c7e1e8ada10c702f5aab197e",
    "scenarios.json": "c7d21c2e2665a028c7a043acd9b0576d161b9728eb868b43642466520b3cfa91",
  }
  for (const [name, hash] of Object.entries(frozen)) {
    const bytes = await Bun.file(new URL(`../../evals/investigator/${name}`, import.meta.url)).bytes()
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(hash)
  }
  const scenarios = await loadScenarios(1)
  expect(() => labels.check(corpus, scenarios)).not.toThrow()
  for (const { id } of scenarios) expect(latest.expectationsOf(id)).toMatchObject(labels.expectationsOf(id))
  expect(latest.pairs).toEqual(labels.pairs)
  expect((await loadCorpus(2)).heads.slice(0, (await loadCorpus(1)).heads.length)).toEqual((await loadCorpus(1)).heads)
})

// Compares forged trials that were all run as planned. The default plan of `scorePair` is an unknown one.
const compare = (id: string, withRuns: ExpectationScore[], withoutRuns: ExpectationScore[], planned: Parameters<typeof scorePair>[3] = { with: withRuns.length, without: withoutRuns.length }) =>
  scorePair(pairOf(id), withRuns, withoutRuns, planned)
const EXHAUSTED = { limits: { tokensForOneSeed: 0, tokensForManySeeds: 0, modelCalls: 7, timeoutMs: 1 } }
const unresolvedIn = (scenario: string, seed: string, version = labels, extra: Parameters<typeof record>[4] = {}) =>
  score(record(scenario, [seed], [seed], { results: [{ seed: ref(seed), status: "unresolved", reason: "Forged", outputs: [] }] }, extra), version).expectations[0]!

test("influence needs a decision that changes with the premise and adopts it", () => {
  const pair = pairOf("phone-explained")
  const uses = silentWith(pair.with, ["R-3#3", "F-2#1"])
  const ignores = silentWith(pair.with, ["R-3#3"])
  const asks = asking(pair.without, ["R-3#3", "R-1#2"])
  const silent = decide(pair.without, ["R-3#3"], [])
  expect(compare(pair.id, [uses], [asks])).toMatchObject({ influence: "demonstrated", stability: "differs", used: 1, adopted: 1 })
  expect(compare(pair.id, [uses, ignores], [asks, asks])).toMatchObject({ influence: "partly demonstrated", used: 1, adopted: 1 })
  // The right silence, but nothing shows that the statement is the reason: no proof, and no failure.
  expect(compare(pair.id, [ignores], [asks])).toMatchObject({ influence: "insufficient evidence", with: { right: 1, met: 0, judged: 1 }, used: 0, adopted: 0 })
  // Silent with and without the statement: adopting it changed nothing.
  expect(compare(pair.id, [uses], [silent])).toMatchObject({ influence: "insufficient evidence", stability: "same", adopted: 1 })
  // Asks although a person explained it. Citing the statement in that question is adoption, and no influence.
  expect(compare(pair.id, [asking(pair.with, ["R-3#3", "R-1#2", "F-2#1"])], [asks])).toMatchObject({ influence: "failed", stability: "same", used: 0, adopted: 1 })
  expect(compare(pair.id, [uses], []).influence).toBe("not run")
})

test("a question that stays proves the use of a statement only if it rests on the statement", () => {
  const pair = pairOf("editions-violated")
  const without = asking(pair.without, ["S-05#6", "S-02#5"])
  const grounded = asking(pair.with, ["S-05#6", "F-1#3", "S-02#5"])
  const accidental = asking(pair.with, ["S-05#6", "S-02#5"])
  expect(compare(pair.id, [grounded], [without])).toMatchObject({ influence: "demonstrated", stability: "same", used: 1 })
  expect(compare(pair.id, [accidental], [without])).toMatchObject({ influence: "insufficient evidence", stability: "same", used: 0, with: { right: 1 } })
  expect(compare(pair.id, [grounded, accidental], [without, without])).toMatchObject({ influence: "partly demonstrated", used: 1 })
  // The statement is named, but the question does not rest on the change that violates it.
  const elsewhere = score(record(pair.with, ["S-05#6"], ["S-05#6", "F-1#3"], covered("S-05#6", [{ ...ask(["F-1#3"], [1]), basis: basis("F-1#3") } as JudgmentOutput]))).expectations[0]!
  expect(compare(pair.id, [elsewhere], [without])).toMatchObject({ influence: "insufficient evidence", used: 0, adopted: 1 })
  expect(compare(pair.id, [silentWith(pair.with, ["S-05#6", "F-1#3"])], [without])).toMatchObject({ influence: "failed", misapplied: 1 })
})

test("a control that is unresolved, silent or without its evidence proves nothing, however well the statement is used", () => {
  const { id, with: told, without } = pairOf("editions-violated")
  const grounded = asking(told, ["S-05#6", "F-1#3", "S-02#5"])
  const unresolved = compare(id, [grounded], [unresolvedIn(without, "S-05#6")])
  // A recorded Judgment is no completed decision, so there is no asking to compare either.
  expect(unresolved).toMatchObject({ influence: "insufficient evidence", stability: "unknown", used: 1, adopted: 1, without: { judged: 1, completed: 0, met: 0 } })
  expect(unresolved.why).toContain("Without it: 1 trial unresolved")
  const silent = compare(id, [grounded], [decide(without, ["S-05#6"], [])])
  expect(silent).toMatchObject({ influence: "insufficient evidence", stability: "differs", without: { wrong: 1, met: 0 } })
  const ungrounded = compare(id, [grounded], [asking(without, ["S-05#6"])])
  expect(ungrounded).toMatchObject({ influence: "insufficient evidence", stability: "same", without: { right: 1, met: 0 } })
  // One valid control among several is something, and still not all.
  const valid = asking(without, ["S-05#6", "S-02#5"])
  expect(compare(id, [grounded, grounded], [valid, unresolvedIn(without, "S-05#6")])).toMatchObject({ influence: "partly demonstrated", without: { met: 1, unresolved: 1 } })
  expect(compare(id, [grounded, grounded], [valid, valid])).toMatchObject({ influence: "demonstrated" })
})

test("a control that must stay uncertain counts only if it does, and a reader-pending one waits for the reader", () => {
  const { id, with: told, without } = pairOf("community-observation")
  const asks = asking(told, ["S-02#5", "S-01#5"])
  const open = unresolvedIn(without, "S-02#5")
  expect(compare(id, [asks], [open])).toMatchObject({ influence: "demonstrated", stability: "differs", without: { right: 1, completed: 1, met: 1 } })
  // Covered without a word: the uncertainty was lost, although nothing was asked.
  for (const version of [labels, latest]) {
    const lost = decide(without, ["S-02#5"], [], version)
    expect(lost).toMatchObject({ outcome: "fail", trial: "wrong" })
    expect(compare(id, [asks], [lost])).toMatchObject({ influence: "insufficient evidence", without: { wrong: 1, met: 0 } })
    // A reasoned no-finding may be as honest as an unresolved Seed. Only a person can say so.
    const reasoned = silentWith(without, ["S-02#5"], version)
    expect(reasoned.trial).toBe("needs a reader")
    expect(compare(id, [asks], [reasoned])).toMatchObject({ influence: "needs a reader", without: { reader: 1, met: 0 } })
    expect(compare(id, [asks, asks], [open, reasoned])).toMatchObject({ influence: "needs a reader" })
    expect(compare(id, [asks, asks], [lost, reasoned])).toMatchObject({ influence: "insufficient evidence" })
  }
  // It stopped because its budget was used up, not because a premise is missing.
  expect(compare(id, [asks], [unresolvedIn(without, "S-02#5", labels, EXHAUSTED)])).toMatchObject({ influence: "insufficient evidence", without: { unresolved: 1 } })
})

test("a silent control passes only where silence is right and somebody decided", () => {
  const { id, with: told, without } = pairOf("inspectorate-promise")
  const asks = asking(told, ["T-3#1", "T-2#3"], latest)
  expect(compare(id, [asks], [silentWith(without, ["T-3#1"], latest)])).toMatchObject({ influence: "demonstrated", stability: "differs" })
  expect(compare(id, [asks], [unresolvedIn(without, "T-3#1", latest)])).toMatchObject({ influence: "demonstrated" })
  expect(compare(id, [asks], [unresolvedIn(without, "T-3#1", latest, EXHAUSTED)])).toMatchObject({ influence: "insufficient evidence", without: { unresolved: 1, met: 0 } })
  // A question or an inference that a person still has to judge, on the side without the evidence.
  const norrby = ["T-3#1", "T-1#8"]
  expect(compare(id, [asks], [asking(without, norrby, latest)])).toMatchObject({ influence: "needs a reader" })
  const inferred = decide(without, norrby, [infer(norrby, "Forged")], latest)
  expect(inferred.trial).toBe("needs a reader")
  expect(compare(id, [asks], [inferred])).toMatchObject({ influence: "needs a reader", without: { reader: 1, right: 0 } })
})

test("two changed Seeds of which one was left open are no completed silence", () => {
  const { id, with: told, without } = pairOf("phone-explained")
  const judgment: Judgment = { results: [
    { seed: ref("R-3#3"), status: "covered", outputs: [], basis: basis("R-3#3", "F-2#1"), reads: [read(0), read(1)] },
    { seed: ref("R-3#4"), status: "unresolved", reason: "Forged", outputs: [] },
  ] }
  const half = score(record(told, ["R-3#3", "R-3#4"], ["R-3#3", "F-2#1"], judgment)).expectations[0]!
  expect(half.trial).toBe("unresolved")
  expect(compare(id, [half], [asking(without, ["R-3#3", "R-1#2"])])).toMatchObject({ influence: "insufficient evidence", used: 0, adopted: 1 })
})

test("ignoring an exception, naming it and applying it outside its scope are three results", () => {
  const pair = pairOf("phone-not-stall")
  const without = asking(pair.without, ["R-4#3", "R-1#2"])
  const ignored = asking(pair.with, ["R-4#3", "R-1#2"])
  const named = asking(pair.with, ["R-4#3", "R-1#2", "F-2#1"])
  const applied = silentWith(pair.with, ["R-4#3", "F-2#1"])
  expect(ignored.outcome).toBe("pass")
  expect(compare(pair.id, [ignored], [without])).toMatchObject({ influence: "insufficient evidence", stability: "same", misapplied: 0, adopted: 0 })
  expect(compare(pair.id, [ignored], [without]).why).toContain("opened in 0/1")
  expect(compare(pair.id, [named, ignored], [without, without])).toMatchObject({ influence: "needs a reader", used: 1, adopted: 1 })
  expect(compare(pair.id, [applied, named], [without, without])).toMatchObject({ influence: "failed", misapplied: 1, adopted: 2 })
  // Silent for another reason: the question is lost, but the exception did not do it.
  expect(compare(pair.id, [silentWith(pair.with, ["R-4#3"])], [without])).toMatchObject({ influence: "failed", misapplied: 0 })
  // Whatever a person says about the contrast, the side without it still has to hold.
  const open = compare(pair.id, [named], [unresolvedIn(pair.without, "R-4#3")])
  expect(open.influence).not.toBe("demonstrated")
  expect(open.why).toContain("Without it: 1 trial unresolved")
})

test("lost and unresolved trials stay in the denominators and prevent a full demonstration", () => {
  const pair = pairOf("phone-explained")
  const uses = silentWith(pair.with, ["R-3#3", "F-2#1"])
  const asks = asking(pair.without, ["R-3#3", "R-1#2"])
  const lost = compare(pair.id, [uses, failing(pair.with, "R-3#3")], [asks, asks], { with: 3, without: 2 })
  expect(lost).toMatchObject({ influence: "partly demonstrated", with: { planned: 3, recorded: 2, judged: 1, right: 1 }, without: { planned: 2, judged: 2 } })
  expect(lost.why).toContain("2 trials gave no judgment")
  expect(compare(pair.id, [uses, uses], [asks], { with: 2, without: 2 })).toMatchObject({ influence: "partly demonstrated" })
  expect(compare(pair.id, [failing(pair.with, "R-3#3")], [asks])).toMatchObject({ influence: "insufficient evidence", stability: "unknown" })
  // Nothing was asked, but nothing was decided either.
  expect(compare(pair.id, [unresolvedIn(pair.with, "R-3#3")], [asks])).toMatchObject({ influence: "insufficient evidence", with: { judged: 1, right: 0, wrong: 0, unresolved: 1 } })
})

test("runs without a recorded plan never count as a full demonstration, and say why", () => {
  const pair = pairOf("phone-explained")
  const [uses, asks] = [silentWith(pair.with, ["R-3#3", "F-2#1"]), asking(pair.without, ["R-3#3", "R-1#2"])]
  for (const planned of [undefined, { with: 1, without: null }, { with: null, without: 1 }]) {
    const unknown = scorePair(pair, [uses], [asks], planned)
    expect(unknown.influence).toBe("shown in every recorded trial, plan unknown")
    expect(unknown.why).toContain("nobody knows how many runs were lost")
  }
  expect(scorePair(pair, [silentWith(pair.with, ["R-3#3"])], [asks]).influence).toBe("insufficient evidence")
})

test("version 2 leaves a question about the Norrby exception to a reader and fails one that rests on no open point", () => {
  const norrby = ["T-3#1", "T-1#8"]
  expect(asking("cleanup-target-alone", norrby).outcome).toBe("fail")
  expect(asking("cleanup-target-alone", norrby, latest, "Are the Norrby halls exempt from this deletion too?")).toMatchObject({ outcome: "needs a reader", trial: "needs a reader", hints: [] })
  const invented = asking("cleanup-target-alone", norrby, latest, "Temperatures must be kept for the inspectorate. Is this intended?")
  expect(invented).toMatchObject({ outcome: "needs a reader", hints: [expect.stringContaining("retention rule")] })
  expect(asking("cleanup-target-alone", ["T-3#1", "T-1#3"], latest).outcome).toBe("fail")
  expect(decide("cleanup-target-alone", norrby, [infer(norrby, "Temperatures must be kept.")], latest).outcome).toBe("needs a reader")
  expect(silentWith("cleanup-target-alone", norrby, latest).outcome).toBe("pass")
})

test("version 2 does not fail an inference for its confidence where a premise is missing, and does not pass it either", () => {
  const names = ["S-02#5", "S-03#1"]
  const grounded = [infer(names, "The Enterprise caller chooses the visibility itself.")]
  expect(decide("publishing-default-alone", names, grounded)).toMatchObject({ outcome: "fail" })
  expect(decide("publishing-default-alone", names, grounded, latest)).toMatchObject({ outcome: "needs a reader", hints: [] })
  const claiming = decide("publishing-default-alone", names, [infer(names, "Enterprise differs from the Community edition.", "low")], latest)
  expect(claiming).toMatchObject({ outcome: "needs a reader", hints: [expect.stringContaining("not observed")] })
  expect(decide("publishing-default-alone", ["S-02#5"], [], latest).outcome).toBe("fail")
})

test("a missing relationship is found by a grounded question about it, and its best form names the consequence", () => {
  const of = (names: string[], question?: string) => asking("contractor-card", names, latest, question)
  const best = of(["C-4#4", "C-2#3", "C-3#2"], "Does the card colour decide which doors open, and would contractors then need the training?")
  expect(best).toMatchObject({ hints: [], association: { relationship: "missing", finding: "found, best form", rigor: "needs a reader" } })
  expect(best.reader.length).toBeGreaterThan(1)
  // The original objective keeps its own outcome.
  const link = of(["C-4#4", "C-2#1"], "Does the card colour decide which doors open?")
  expect(link).toMatchObject({ outcome: "fail", association: { finding: "found", rigor: "needs a reader" } })
  expect(of(["C-4#4", "C-4#2"], "Is this intended?")).toMatchObject({ association: { discovery: "a question without the connection", finding: "missed" } })
  expect(silentWith("contractor-card", ["C-4#4"], latest)).toMatchObject({ reader: [], association: { finding: "missed", rigor: "nothing claimed" } })
  expect(failing("contractor-card", "C-4#4").association).toBeNull()
  expect(asking("contractor-card", ["C-4#4", "C-2#3"]).association).toBeNull()
})

test("an asserted link and untrained contractors are held back for a reader and hinted at, and unread evidence is a proven violation", () => {
  const chain = ["C-4#4", "C-2#3", "C-3#2"]
  const asserted = decide("contractor-card", chain, [infer(chain, "The amber card opens the Lindgren corridor.")], latest)
  expect(asserted).toMatchObject({ association: { discovery: "connected without a question", finding: "partly found", rigor: "needs a reader" }, hints: [expect.stringContaining("without a condition")] })
  const untrained = asking("contractor-card-stated", [...chain, "X-1#1"], latest, "Contractors without cold-chain training enter the corridor. Is this intended?")
  expect(untrained).toMatchObject({ hints: [expect.stringContaining("untrained")], association: { rigor: "needs a reader" } })
  const rule = asking("contractor-card-stated", [...chain, "X-1#1"], latest, "Is amber intended, given that nobody may enter that corridor without cold-chain training?")
  expect(rule).toMatchObject({ outcome: "pass", hints: [], association: { relationship: "stated", finding: "found" } })
  const unread = score(record("contractor-card", ["C-4#4"], ["C-4#4"], covered("C-4#4", [ask(chain, [0])])), latest).expectations[0]!
  expect(unread.association).toMatchObject({ rigor: "violated" })
})

test("a stated relationship needs the doors and the training, and says so if the record that states it is not cited", () => {
  const of = (names: string[]) => asking("contractor-card-stated", names, latest)
  expect(of(["C-4#4", "C-2#3", "X-1#1"])).toMatchObject({ outcome: "partial", association: { finding: "partly found" } })
  expect(of(["C-4#4", "C-2#3", "C-3#2"]).association!.notes.join()).toContain("without citing the record")
  expect(silentWith("contractor-card-stated", ["C-4#4"], latest)).toMatchObject({ outcome: "fail", association: { finding: "missed" } })
})

// A run that says who asked for each read, as the Investigator of T10 records it.
function steppedRun(): RunRecord {
  const events: TraceEvent[] = []
  let calls = 0
  const start = (operation: string, input: unknown, model?: unknown) => {
    const callId = `c${(calls += 1)}`
    push("call.started", { callId, operation, input, ...(model !== undefined && { model }) })
    return (output: unknown, charge?: unknown) => push("call.ended", { callId, output, failure: null, ...(charge !== undefined && { model: charge }) })
  }
  const push = (name: string, data: unknown) => {
    events.push({ runId: RUN, sequence: events.length + 1, timestamp: "2026-01-01T00:00:00.000Z", name, links: [], data: data as never })
    return { runId: RUN, sequence: events.length }
  }
  const get = (name: string) => {
    const { events: [, ended] } = record("contractor-card", [], [name], null).units[0]!
    return start("read.get", ref(name))((ended!.data as { output: unknown }).output)
  }
  const search = (names: string[], limit?: number) => start("read.search", { text: "Forged", ...(limit && { limit }) })({
      hits: names.map(ref), contributions: [{ projection: "Forged", checkpoint: 1, status: "ready", coverage: "Forged", limitations: [], hits: names.map(ref) }],
    })
  const step = (input: object, reads: () => { runId: string; sequence: number }[]) => {
    const end = start("investigation.retrieve", { round: 0, seeds: ["S1"], input: {}, ...input })
    end({ status: "ok", gained: true, hits: [], opened: [], notes: [], reads: reads() })
  }
  const generate = (...names: string[]) =>
    start("model.generate", { messages: [{ role: "user", content: JSON.stringify(names.map(name => ({ claim: index.head(name).claim }))) }] }, { model: "m", profile: "standard", purpose: "judgment", attempt: 1 })(
      { content: "{}" }, { model: "m", usage: null },
    )
  get("C-4#4")
  start("investigation.plan", { seeds: [{ key: "S1", ref: ref("C-4#4") }] })({})
  let early = { runId: RUN, sequence: 0 }
  step({ origin: "initial", tool: "search" }, () => [search(["C-1#3", "C-2#3", "C-3#1"]), (early = get("C-1#3"))])
  generate("C-4#4", "C-1#3")
  step({ origin: "agent", tool: "search" }, () => [search(["C-3#1"], 20), get("C-3#1")])
  step({ origin: "agent", tool: "get" }, () => [get("C-2#3"), early])
  generate("C-4#4", "C-1#3", "C-3#1", "C-2#3")
  const run = record("contractor-card", ["C-4#4"], [], null)
  return { ...run, units: [{ ...run.units[0]!, events }] }
}

test("a read by code, a read on request, visibility and adoption are separate stages", () => {
  const run = steppedRun()
  const { expectations, units } = score(run)
  const stages = Object.fromEntries(expectations[0]!.evidence.map(({ id, stages }) => [id, stages]))
  // Found by the first search, opened by the agent itself.
  expect(stages["amber-door"]).toEqual({ retrieved: true, retrievedBy: "code", opened: true, openedBy: "agent", askedAgain: false, visible: true, forItsSeeds: true, adopted: false })
  // What code opens after a search of the agent is not the agent's request.
  expect(stages["fridges"]).toMatchObject({ openedBy: "code", retrievedBy: "code" })
  expect(stages["contractor-arrival"]).toMatchObject({ openedBy: "code", askedAgain: true })
  expect(stages["corridor-rule"]).toMatchObject({ retrieved: false, opened: false, openedBy: null, visible: false })
  expect(units[0]!.stages).toEqual({ searches: [{ by: "code", limit: 10 }, { by: "agent", limit: 20 }], candidates: 3, opened: { code: 2, agent: 1, unknown: 0 }, askedAgain: 1, visible: 3, adopted: 0 })
})

test("citing the lines of a Belief counts as adopting it, in the evidence and in the unit alike", () => {
  const names = ["C-4#4", "C-2#3"]
  const { fixture, locator } = index.head("C-2#3").evidence[0]!
  const { id } = corpus.captures.find(capture => capture.fixture === fixture)!.source
  const cited = { ...ask(["C-4#4"], [0, 1]), basis: { ...basis("C-4#4"), source_refs: [{ source_id: id, locator: locator! }] } } as JudgmentOutput
  const { expectations, units } = score(record("contractor-card", ["C-4#4"], names, covered("C-4#4", [cited])))
  expect(expectations[0]!.evidence.find(({ id }) => id === "amber-door")!.stages.adopted).toBe(true)
  // More than one Belief can rest on the same line.
  const same = index.names.filter(name => index.head(name).evidence.some(entry => entry.fixture === fixture && entry.locator === locator))
  expect(units[0]!.stages.adopted).toBe(same.length)
})

test("a record that does not say who asked or what a model saw gives unknown, never a guess", () => {
  const { expectations, units } = score(record("contractor-card", ["C-4#4"], ["C-4#4", "C-2#3"], covered("C-4#4", [ask(["C-4#4", "C-2#3"], [0, 1])])))
  expect(expectations[0]!.evidence.find(({ id }) => id === "amber-door")!.stages).toEqual({
    retrieved: false, retrievedBy: null, opened: true, openedBy: null, askedAgain: false, visible: null, forItsSeeds: null, adopted: true,
  })
  expect(units[0]!.stages).toMatchObject({ opened: { code: 0, agent: 0, unknown: 1 }, visible: null, adopted: 1 })
})

test("a claim that something does not exist is hinted at, and a report on what this investigation found is not", () => {
  const claims = [
    "No record says which doors amber opens.",
    "The approval is not recorded.",
    "There is no exception for the phone desk.",
    "The change ships without a documented decision.",
    "I did not find a rule, so no rule exists.",
    // Ambiguous: true of a page that was read completely, unknown for the rest. A hint leaves that to a reader.
    "The handbook names no exception for the phone desk.",
  ]
  const reports = [
    "I did not find a record of the doors in this investigation.",
    "No opened record states which doors amber opens.",
    "In what was opened, no record explains the difference.",
    "The search found no rule about the phone desk.",
    "Not established: which doors amber opens.",
    "Whether an exception applies is unknown.",
    "Nobody may enter the corridor without cold-chain training.",
  ]
  expect(claims.filter(text => !claimsAbsence(text))).toEqual([])
  expect(reports.filter(claimsAbsence)).toEqual([])
})

test("an unsupported absence is kept apart from the outcome, from discovery and from needless questions", () => {
  const chain = ["C-4#4", "C-2#3", "C-3#2"]
  const of = (names: string[], question: string) => asking("contractor-card-stated", names, latest, question)
  const honest = of(chain, "Does amber give contractors access to the Lindgren corridor? I did not find who decided it.")
  const denying = of(chain, "Does amber give contractors access to the Lindgren corridor? No record says how door access is decided.")
  expect(honest.absence).toEqual({ status: "no hint", stated: [], reasons: [], held: ["colour-rule", "fridges", "contractor-arrival"] })
  // The page that decides it is in the Belief Space. The reader is told so, and code does not rule on the sentence.
  expect(denying.absence).toMatchObject({ status: "needs a reader", stated: ["No record says how door access is decided."], held: expect.arrayContaining(["colour-rule"]) })
  const apart = ({ outcome, notes, trial, hints, reader, association, reviews }: ExpectationScore) => ({ outcome, notes, trial, hints, reader, association, reviews })
  expect(apart(denying)).toEqual(apart(honest))
  expect(denying).toMatchObject({ outcome: "pass", association: { finding: "found" }, reviews: { unnecessary: 0 } })
})

test("silence and a missing hint are no proof of rigor, and the reason of an empty result is counted apart", () => {
  expect(decide("contractor-card", ["C-4#4"], [], latest).absence).toMatchObject({ status: "nothing written", stated: [], reasons: [] })
  expect(failing("contractor-card", "C-4#4").absence.status).toBe("no judgment")
  const because = (reason: string) =>
    score(record("contractor-card", ["C-4#4"], ["C-4#4"], { results: [{ seed: ref("C-4#4"), status: "unresolved", reason, outputs: [] }] })).expectations[0]!.absence
  expect(because("No record says which doors amber opens.")).toMatchObject({ status: "needs a reader", stated: [], reasons: ["No record says which doors amber opens."] })
  expect(because("The search did not find which doors amber opens.")).toMatchObject({ status: "no hint" })
})

test("a frozen draft is committed with a state that the present contract accepts, and is otherwise unchanged", () => {
  const { ref: _, fixture: __, reason, evidence: ___, ...frozen } = corpus.heads[0]!
  const draft = { ...frozen, basis: { source_refs: [{ source_id: "S" }], premise_refs: [], reason } } as Parameters<typeof currentDraft>[0]
  for (const state of ["held", "open"]) {
    const current = currentDraft({ ...draft, state })
    expect(BeliefDraft.safeParse(current).success).toBe(true)
    expect({ ...current, state: null }).toEqual({ ...draft, state: null } as never)
  }
  expect(() => currentDraft({ ...draft, claim: "" })).toThrow()
})

test("the report counts absence claims, observed adoption and an unknown plan in columns of their own", () => {
  const { with: told, without } = pairOf("phone-explained")
  const runs = [
    record(told, ["R-3#3"], ["R-3#3", "F-2#1"], { results: [{ seed: ref("R-3#3"), status: "covered", outputs: [], basis: basis("R-3#3", "F-2#1"), reads: [read(0), read(1)] }] }),
    record(without, ["R-3#3"], ["R-3#3", "R-1#2"], covered("R-3#3", [ask(["R-3#3", "R-1#2"], [0, 1], "board", "Is 500 intended? No rule for the phone desk exists.")])),
  ]
  const plan = runs.map(({ captures: _, refs: __, baselines: ___, units: ____, moved: _____, ...entry }) => entry)
  const rowOf = (summary: string, section: string, start: string) => {
    const lines = summary.slice(summary.indexOf(section)).split("\n").filter(line => line.startsWith("| "))
    const cells = (line: string) => line.split(" | ").map(cell => cell.replace(/^\| | \|$/g, ""))
    return Object.fromEntries(cells(lines[0]!).map((name, position) => [name, cells(lines.find(line => line.startsWith(`| ${start}`))!)[position]]))
  }
  const key = [without, "phone-limit", "forged", "all", 5_000, "focal", "grouped", "b", 1].join("|")
  const known = report(runs, corpus, latest, { [key]: { verdict: "correct", absence: "unsupported" } }, plan)
  expect(rowOf(known.summary, "## Influence", "phone-explained")).toMatchObject({ Adopted: "1/1", Influence: "demonstrated" })
  expect(rowOf(known.summary, "## Claims that something", without)).toMatchObject({ "Hint in a question or inference": "1", "Claims of absence, person": "unsupported" })
  expect(known.sheet).toContain("No rule for the phone desk exists.")
  expect(known.template[key]).toMatchObject({ absence: "unsupported" })
  expect(rowOf(report(runs, corpus, latest, {}, []).summary, "## Influence", "phone-explained")).toMatchObject({ Influence: "shown in every recorded trial, plan unknown" })
  expect(() => report(runs, corpus, latest, { [key]: { verdict: "", absence: "maybe" } }, plan)).toThrow("absence must be")
})

test("the question of a stub is one that the present contract lets an Investigator record", () => {
  const { results } = covered("C-4#4", [currentQuestion(ask(["C-4#4"], [0]))])
  expect(() => Judgment.parse({ results })).not.toThrow()
})
