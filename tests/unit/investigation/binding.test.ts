// SIMULATED model: the tests write its answers. They check that what a question depends on is bound to this very question,
// with the exact revision and the read behind it, and what happens to an answer that leaves it out.
import { beforeEach, describe, expect, test } from "bun:test"
import { ActorKind, type BeliefRef, evidenceOf, type ModelMessage, MutationStatus, MutationType } from "../../../contracts"
import { OUTCOME } from "../../../src/modules/investigation"
import { Answer } from "../../../src/modules/investigation/answer"
import { as } from "../../contract/examples"
import { admitLines, answering, ask, calling, inference, investigationHarness, keyOf, plan, recordsIn, refs, seedAnswer } from "../../investigation-harness"

const RULE = "Parcels above 30 kg need two couriers"
const LOCKERS = "Parcels in lockers may weigh at most 20 kg"
const CHANGE = "The tour planner assigns one courier to parcels of 40 kg"

let harness: ReturnType<typeof investigationHarness>
let rule: BeliefRef
let lockers: BeliefRef
let change: BeliefRef
let other: BeliefRef
beforeEach(async () => {
  harness = investigationHarness()
  // One operation each, so that a rule can be retired without the others.
  ;[rule] = (await admitLines(harness.core, "couriers", [{ claim: RULE, kind: "asserted" }])) as [BeliefRef]
  ;[lockers] = (await admitLines(harness.core, "lockers", [{ claim: LOCKERS, kind: "asserted" }])) as [BeliefRef]
  ;[change] = (await admitLines(harness.core, "planner", [{ claim: CHANGE }])) as [BeliefRef]
  ;[other] = (await admitLines(harness.core, "invoices", [{ claim: "Invoices are printed in blue" }])) as [BeliefRef]
})

type Run = Awaited<ReturnType<typeof harness.investigate>>
type Keys = { rule: string; lockers: string }
const keysIn = (messages: ModelMessage[]): Keys => ({ rule: keyOf(messages, RULE), lockers: keyOf(messages, LOCKERS) })
const different = (overrides: object) => seedAnswer("S1", { comparison: "different", rationale: "One courier is fewer than the rule asks for", ...overrides })
const question = (overrides: object = {}) => ({ about: "S1", ...ask({ question: "Is one courier intended?", reason: "The rule asks for two" }), evidence: ["S1"], ...overrides })
// One answer after another. The last one is the repair, if there is more than one.
const judge = (...results: ((keys: Keys) => object)[]) => harness.investigate([change], [plan(), ...results.map(write => answering(messages => [write(keysIn(messages))]))])
const outcomeOf = (run: Run) => run.calls.find(({ operation }) => operation === OUTCOME)!
const problemsOf = (run: Run): string => (outcomeOf(run).input.repaired?.S1 ?? []).join("; ")
const basisOf = (run: Run, outputIndex = 0) => evidenceOf(run.record, { resultIndex: 0, outputIndex })
// The Beliefs that the reads of one output opened, from the recorded calls.
const readBy = (run: Run, outputIndex = 0) =>
  basisOf(run, outputIndex).reads.map(({ sequence }) => (run.events[sequence]!.data as any).output.value.belief).map(({ id, revision }) => ({ belief_id: id, revision }))

const bound = ({ rule }: Keys) => different({ questions: [question({ against: rule })] })

describe("a question about an existing Belief", () => {
  test("adopts what it is about and the rule that it is set against, each with its own read, and nothing else", async () => {
    const run = await judge(bound)
    expect(problemsOf(run)).toBe("")
    expect(run.results).toMatchObject([{ outputs: [{ classification: "difference", intent: { target: { ref: change } } }] }])
    expect(basisOf(run).basis).toMatchObject({ premise_refs: [change, rule], source_refs: [] })
    expect(readBy(run)).toEqual([change, rule])
    // The other rule was opened too. That adopts nothing.
    expect(outcomeOf(run).output.seeds[0].evidence).toContainEqual({ key: expect.any(String), belief: lockers, use: "omitted", why: null })
  })

  test("is sent back if only the comparison cites the rule, and the repair binds it", async () => {
    const run = await judge(({ rule }) => different({ evidence: ["S1", rule], questions: [question()] }), bound)
    expect(problemsOf(run)).toContain('"against" is missing')
    expect(problemsOf(run)).toMatch(/the comparison names B\d+, but no question cites it/)
    expect(run.requests.map(({ purpose }) => purpose)).toEqual(["planning", "judgment", "repair"])
    expect(refs(basisOf(run).basis.premise_refs)).toEqual(refs([change, rule]))
  })

  test("is not recorded if the repair does not bind it either, and nothing is adopted for it", async () => {
    const unbound = ({ rule }: Keys) => different({ evidence: ["S1", rule], questions: [question()] })
    const run = await judge(unbound, unbound)
    expect(run.results).toMatchObject([{ status: "unresolved", reason: expect.stringContaining('"against" is missing'), outputs: [] }])
    expect(outcomeOf(run).output.seeds[0].evidence.map(({ use }: { use: string }) => use)).not.toContain("adopted")
  })

  test("may name no record that it does not cite", async () => {
    const run = await judge(({ rule, lockers }) => different({ questions: [question({ against: rule, reason: `${rule} asks for two, and ${lockers} for less weight` })] }), bound)
    expect(problemsOf(run)).toMatch(/questions\.0 names B\d+ without citing it/)
    expect(run.results).toMatchObject([{ status: "covered" }])
  })

  test("that has no other side contradicts a difference, and may still ask about the wording of one record", async () => {
    const alone = question({ against: null })
    const run = await judge(() => different({ questions: [alone] }), () => seedAnswer("S1", { comparison: "insufficient", questions: [alone] }))
    expect(problemsOf(run)).toContain('no question says in "against"')
    expect(run.results).toMatchObject([{ outputs: [{ classification: "open_question", basis: { premise_refs: [change] } }] }])
  })

  // A LIMIT, not a wish. Code sees keys. That these words speak of a rule is up to the model, and the instructions ask for it.
  test("that describes a rule in words and denies another side is accepted if no key gives it away", async () => {
    const run = await judge(() => seedAnswer("S1", { comparison: "insufficient", questions: [question({ against: null, reason: "The courier rule asks for two" })] }))
    expect(problemsOf(run)).toBe("")
    expect(basisOf(run).basis.premise_refs).toEqual([change])
  })
})

describe("what a question is set against", () => {
  test.each<[string, (keys: Keys) => string, string]>([
    ["a key nobody assigned", () => "B99", "B99 is no evidence you were shown"],
    ["a source instead of a fragment", () => "D1", "D1 is a source"],
    ["an exact ID", () => refs([rule])[0]!, "is no evidence you were shown"],
    ["what it is about", () => "S1", "nothing but S1 itself is cited"],
  ])("cannot be %s", async (_, against, problem) => {
    const bad = (keys: Keys) => different({ questions: [question({ against: against(keys) })] })
    const run = await judge(bad, bad)
    expect(problemsOf(run)).toContain(problem)
    expect(run.results).toMatchObject([{ status: "unresolved", outputs: [] }])
  })

  test("cannot be the very lines that the record in question cites", async () => {
    const ownLines = answering(messages => [different({ questions: [question({ against: recordsIn(messages).find(({ text }) => text?.includes(CHANGE))!.key })] })])
    const reads = calling(...["D1", "D2", "D3"].map((source): [string, object] => ["read_source", { seeds: ["S1"], input: { source, lines: "L1" } }]))
    const run = await harness.investigate([change], [plan(), reads, ownLines, ownLines])
    expect(problemsOf(run)).toContain("nothing but S1 itself is cited")
    expect(run.results).toMatchObject([{ status: "unresolved" }])
  })

  test("may repeat what it is about if the evidence holds the other side", async () => {
    const run = await judge(({ rule }) => different({ questions: [question({ about: rule, evidence: ["S1", rule], against: rule })] }))
    expect(problemsOf(run)).toBe("")
    expect(run.results).toMatchObject([{ outputs: [{ classification: "difference", intent: { target: { ref: rule } }, basis: { premise_refs: [rule, change] } }] }])
  })

  // An index that lags still names the revision from before the retirement.
  test("cannot be a record that is no longer held", async () => {
    const { watermark } = await harness.core.snapshot()
    const retire = { type: MutationType.Retire, target: rule, reason: "The rule was dropped" }
    const retired = await harness.core.commit({ operation_id: "op-drop", ...as(ActorKind.Dream), causes: [], mutations: [retire] }, as(ActorKind.Dream))
    expect(retired.status).toBe(MutationStatus.Committed)
    harness.simulated.holdAt(watermark)
    const run = await judge(bound, bound)
    expect(problemsOf(run)).toContain("is no longer held")
    expect(run.results).toMatchObject([{ status: "unresolved", outputs: [] }])
  })

  test("needs a read for this Seed, which code makes without a repair", async () => {
    // The rule was found for the change alone. The second Seed names it without having opened it.
    const asks = answering(messages => [seedAnswer("S1"), { ...different({ questions: [question({ about: "S2", evidence: ["S2"], against: keyOf(messages, RULE) })] }), seed: "S2" }])
    const run = await harness.investigate([change, other], [plan(), asks])
    expect(outcomeOf(run).input.repaired).toBeNull()
    const { basis, reads } = evidenceOf(run.record, { resultIndex: 1, outputIndex: 0 })
    expect(basis.premise_refs).toEqual([other, rule])
    const bindsFor = run.events.findIndex(({ data }) => (data as any).input?.origin === "answer")
    expect(bindsFor).toBeGreaterThan(-1)
    expect(reads.at(-1)!.sequence).toBeGreaterThan(bindsFor)
  })
})

// The real model does this in some answers. The question was then lost, and "different" had nothing to show for it.
describe("a question beside the results", () => {
  const beside = (write: (keys: Keys) => { results: object[] } & Record<string, unknown>) => ({ output: (messages: ModelMessage[]) => write(keysIn(messages)) })

  test("is taken into the only result, with what was set aside", async () => {
    const run = await harness.investigate([change], [plan(), beside(({ rule, lockers }) => ({ results: [different({ questions: undefined })], questions: [question({ against: rule })], set_aside: [{ key: lockers, why: "No locker is involved" }] }))])
    expect(problemsOf(run)).toBe("")
    expect(basisOf(run).basis.premise_refs).toEqual([change, rule])
    expect(outcomeOf(run).output.seeds[0].evidence).toContainEqual({ key: expect.any(String), belief: lockers, use: "omitted", why: "No locker is involved" })
  })

  test("goes to the Seed that it names, and the others stay as they are", async () => {
    const asked = ({ rule }: Keys) => question({ about: rule, against: "S2", evidence: [rule] })
    const run = await harness.investigate([other, change], [plan(), beside(keys => ({ results: [seedAnswer("S1"), { ...different({}), seed: "S2" }], questions: [asked(keys)] }))])
    expect(run.results).toMatchObject([{ status: "covered", outputs: [] }, { outputs: [{ intent: { target: { ref: rule } }, basis: { premise_refs: [rule, change] } }] }])
  })

  test("is checked like any other, and is not lost if it names no Seed", async () => {
    const invalid = beside(({ rule }) => ({ results: [different({})], questions: [question({ against: "B99", evidence: [rule] })] }))
    const run = await harness.investigate([change], [plan(), invalid, invalid])
    expect(run.results).toMatchObject([{ status: "unresolved", outputs: [] }])
    const stray = beside(({ rule }) => ({ results: [seedAnswer("S1"), seedAnswer("S2")], questions: [question({ about: rule, against: null, evidence: [rule] })] }))
    const sent = await harness.investigate([change, other], [plan(), stray, answering(() => [seedAnswer("S1")])])
    expect(Object.keys(outcomeOf(sent).input.repaired)).toEqual(["S1"])
  })
})

// The model can read a source for one Seed and cite it for another, in its first answer or in the repair.
describe("lines that were read for another Seed", () => {
  const reads = calling(...["D1", "D2", "D3", "D4"].map((source): [string, object] => ["read_source", { seeds: ["S1"], input: { source, lines: "L1" } }]))
  const linesIn = (messages: ModelMessage[]) => recordsIn(messages).find(({ text }) => text?.includes(RULE))!.key as string
  const asks = (messages: ModelMessage[]) => ({ ...different({ questions: [question({ about: "S2", evidence: ["S2"], against: linesIn(messages) })] }), seed: "S2" })
  const expectBound = (run: Run, origin: string) => {
    const readsAgain = run.calls.filter(({ input }) => input?.origin === origin && input.tool === "read_source")
    const { basis, reads } = evidenceOf(run.record, { resultIndex: 1, outputIndex: 0 })
    expect(basis).toMatchObject({ premise_refs: [other], source_refs: [{ locator: "L1" }] })
    expect(readsAgain).toMatchObject([{ input: { seeds: ["S2"] }, output: { status: "ok" } }])
    // The read behind it is the one that was made for this Seed.
    expect(reads.at(-1)).toEqual(readsAgain[0]!.output.reads[0])
  }

  test("are read for this one without a repair", async () => {
    const run = await harness.investigate([change, other], [plan(), reads, answering(messages => [seedAnswer("S1"), asks(messages)])])
    expect(outcomeOf(run).input.repaired).toBeNull()
    expectBound(run, "answer")
  })

  test("are read for this one if only the repair cites them", async () => {
    // Both Seeds go to the repair, so it is shown what was read for either.
    const empty = answering(() => [different({}), { ...different({}), seed: "S2" }])
    const run = await harness.investigate([change, other], [plan(), reads, empty, answering(messages => [seedAnswer("S1"), asks(messages)])])
    expect(Object.keys(outcomeOf(run).input.repaired)).toEqual(["S1", "S2"])
    expectBound(run, "repair")
  })

  test("do not carry a record that the model was never shown", async () => {
    const unseen = () => ({ ...different({ questions: [question({ about: "S2", evidence: ["S2"], against: "F99" })] }), seed: "S2" })
    const run = await harness.investigate([change, other], [plan(), answering(() => [seedAnswer("S1"), unseen()]), answering(() => [unseen()])])
    expect(run.results[1]).toMatchObject({ status: "unresolved", outputs: [] })
  })
})

describe("several outputs of one Seed", () => {
  test("each adopt their own premises, and none gets an argument about records that it does not cite", async () => {
    const run = await judge(({ rule, lockers }) =>
      different({
        rationale: `S1 departs from ${rule} and touches ${lockers}`,
        evidence: ["S1", rule, lockers],
        questions: [question({ against: rule }), question({ question: "Does the planner send such parcels to lockers?", reason: "Lockers hold less", against: lockers })],
      }),
    )
    expect(problemsOf(run)).toBe("")
    expect([0, 1].map(index => basisOf(run, index).basis)).toMatchObject([
      { premise_refs: [change, rule], reason: "The rule asks for two" },
      { premise_refs: [change, lockers], reason: "Lockers hold less" },
    ])
    expect([0, 1].map(index => readBy(run, index))).toEqual([[change, rule], [change, lockers]])
  })

  test("a question about a new inference adopts its other side, and neither the inference nor its neighbor does", async () => {
    const run = await judge(({ rule, lockers }) =>
      different({
        evidence: ["S1", rule, lockers],
        inferences: [
          inference(["S1", lockers], { claim: "Parcels of 40 kg never go to lockers" }),
          inference(["S1", lockers], { claim: "The planner looks at no weight", ask: ask({ against: rule }) }),
        ],
      }),
    )
    expect(problemsOf(run)).toBe("")
    expect([0, 1, 2].map(index => basisOf(run, index).basis.premise_refs)).toEqual([[change, lockers], [change, lockers], [change, lockers, rule]])
    expect(run.results[0]!.outputs[2]).toMatchObject({ classification: "difference", intent: { target: { outputIndex: 1 } } })
  })

  // An unresolved result can hold no outputs, and a covered one could not say that a question is missing.
  test("one that stays unbound after the repair leaves the whole Seed open, and other Seeds as they were", async () => {
    const mixed = answering(messages => [different({ questions: [question({ against: keyOf(messages, RULE) }), question({ against: "B99" })] }), seedAnswer("S2")])
    const run = await harness.investigate([change, other], [plan(), mixed, mixed])
    expect(run.results).toMatchObject([{ status: "unresolved", reason: expect.stringContaining("questions.1: B99 is no evidence"), outputs: [] }, { status: "covered" }])
  })

  test("the repair can drop the unbound one and keep the other as it was", async () => {
    const run = await judge(({ rule }) => different({ questions: [question({ against: rule }), question({ against: "B99" })] }), bound)
    expect(run.results[0]!.outputs).toHaveLength(1)
    expect(problemsOf(run)).toContain("questions.1: B99")
  })
})

// Seen in a run with the real model: it concluded that a change contradicts what people had decided, cited the very line of
// their decision and left out the Belief that was asserted from it. Nothing said that the decision had not been adopted.
describe("the lines of a rule without the rule", () => {
  const reads = calling(...["D1", "D2", "D3"].map((source): [string, object] => ["read_source", { seeds: ["S1"], input: { source, lines: "L1" } }]))
  const linesOf = (messages: ModelMessage[], claim: string) => recordsIn(messages).find(({ text }) => text?.includes(claim))!.key as string
  const concludes = (...cited: ((messages: ModelMessage[]) => string)[]) => (messages: ModelMessage[]) => [different({ inferences: [inference(["S1", ...cited.map(key => key(messages))])] })]
  const theLines = (messages: ModelMessage[]) => linesOf(messages, RULE)
  const theRule = (messages: ModelMessage[]) => keyOf(messages, RULE)
  const investigate = (...answers: ((messages: ModelMessage[]) => object[])[]) => harness.investigate([change], [plan(), reads, ...answers.map(answering)])

  test("send a conclusion back once, and the repair adopts the rule with its revision and read", async () => {
    const run = await investigate(concludes(theLines), concludes(theLines, theRule))
    expect(problemsOf(run)).toMatch(/^inferences\.0 cites F\d+, but not what was asserted from these lines: B\d+\./)
    expect(basisOf(run).basis).toMatchObject({ premise_refs: [change, rule], source_refs: [{ locator: "L1" }] })
  })

  test("leave the conclusion as it was if the repair is no better, and the trace shows the rule as not adopted", async () => {
    const run = await investigate(concludes(theLines), () => [{}])
    expect(basisOf(run).basis.premise_refs).toEqual([change])
    expect(outcomeOf(run).output.seeds[0].evidence).toContainEqual({ key: expect.any(String), belief: rule, use: "omitted", why: null })
  })

  test("cost nothing if the rule is cited, was set aside with a reason, or the lines state none", async () => {
    const setAside = (messages: ModelMessage[]) => concludes(theLines)(messages).map(result => ({ ...result, set_aside: [{ key: theRule(messages), why: "Only the date in this line matters" }] }))
    for (const write of [concludes(theLines, theRule), setAside, concludes(messages => linesOf(messages, CHANGE), theRule)]) expect(problemsOf(await investigate(write))).toBe("")
  })

  test("are no side of a question either", async () => {
    const asks = (against: (messages: ModelMessage[]) => string) => (messages: ModelMessage[]) => [different({ questions: [question({ against: against(messages) })] })]
    const run = await investigate(asks(theLines), asks(theRule))
    expect(problemsOf(run)).toMatch(/questions\.0 cites F\d+, but not what was asserted/)
    expect(basisOf(run).basis.premise_refs).toEqual([change, rule])
  })
})

describe("a record that only the comparison names", () => {
  const extra = ({ rule, lockers }: Keys) => different({ evidence: ["S1", rule, lockers], questions: [question({ against: rule })] })
  const oneSided = ({ rule }: Keys) => seedAnswer("S1", { comparison: "insufficient", evidence: ["S1", rule], questions: [question({ against: null })] })
  const droppedIn = (run: Run) => outcomeOf(run).output.seeds[0].dropped
  const ALONE = expect.stringMatching(/^B\d+ is named by the comparison alone$/)

  test("costs nothing beside a question that names its other side, and the trace says that nothing adopted it", async () => {
    const run = await judge(extra)
    expect(problemsOf(run)).toBe("")
    expect(basisOf(run).basis.premise_refs).toEqual([change, rule])
    expect(droppedIn(run)).toEqual([ALONE])
    const aside = await judge(keys => ({ ...extra(keys), set_aside: [{ key: keys.lockers, why: "No locker is involved" }] }))
    expect(droppedIn(aside)).toEqual([])
  })

  test("is asked about once if a question names no other side, and then bound or set aside", async () => {
    const run = await judge(oneSided, bound)
    expect(problemsOf(run)).toMatch(/^the comparison names B\d+, but no question cites it/)
    expect(basisOf(run).basis.premise_refs).toEqual([change, rule])
    const aside = await judge(keys => ({ ...oneSided(keys), set_aside: [{ key: keys.rule, why: "It is about another matter" }] }))
    expect(problemsOf(aside)).toBe("")
  })

  test("is opened for the Seed first if only a search had found it", async () => {
    const asks = (messages: ModelMessage[]) => ({ ...oneSided(keysIn(messages)), seed: "S2", questions: [question({ about: "S2", evidence: ["S2"], against: null })] })
    const binds = (messages: ModelMessage[]) => ({ ...different({ questions: [question({ about: "S2", evidence: ["S2"], against: keyOf(messages, RULE) })] }), seed: "S2" })
    const run = await harness.investigate([change, other], [plan(), answering(messages => [seedAnswer("S1"), { ...asks(messages), evidence: ["S2", keyOf(messages, RULE)] }]), answering(messages => [binds(messages)])])
    expect(outcomeOf(run).input.repaired.S2.join()).toContain("but no question cites it")
    expect(evidenceOf(run.record, { resultIndex: 1, outputIndex: 0 }).basis.premise_refs).toEqual([other, rule])
  })

  test("costs no valid question if the repair repeats it, is worse or cannot be paid", async () => {
    const stands = (run: Run) => {
      expect(run.results).toMatchObject([{ status: "covered", outputs: [{ classification: "open_question", basis: { premise_refs: [change] } }] }])
      expect(droppedIn(run)).toEqual([ALONE])
    }
    stands(await judge(oneSided, oneSided))
    stands(await judge(oneSided, () => different({ questions: [question({ against: "B99" })] })))
    stands(await harness.investigate([change], [plan(), answering(messages => [oneSided(keysIn(messages))])], { budget: { maxModelCalls: 2 } }))
  })

  test("is noted for an explanation without outputs as well", async () => {
    const run = await judge(({ rule, lockers }) => seedAnswer("S1", { comparison: "explained", rationale: `${rule} covers it, like ${lockers}`, evidence: [rule] }))
    expect(run.results).toMatchObject([{ basis: { premise_refs: [rule] } }])
    expect(droppedIn(run)).toEqual([ALONE])
  })
})

test("the model is shown that every question has to say it, if only by null", () => {
  const question = (Answer.toJSONSchema({ io: "input" }) as any).properties.results.items.properties.questions.items
  expect(question.required).toContain("against")
})
