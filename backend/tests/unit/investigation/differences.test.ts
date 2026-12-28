// SIMULATED model throughout: a test writes every answer. So these tests show what code lets through and records, from the
// proposal to the final disposition, and what the instructions say. Whether a model finds two things comparable and a
// difference material is for `bun run eval:skeptic`.
import { beforeEach, describe, expect, test } from "bun:test"
import { type BeliefRef, evidenceOf, type ModelMessage } from "@beliefloop/contracts"
import { REVIEW } from "../../../src/modules/investigation"
import { admitLines, answering, answers, ask, calling, inference, investigationHarness, keyOf, plan, seedAnswer } from "../../investigation-harness"

let harness: ReturnType<typeof investigationHarness>
beforeEach(() => {
  harness = investigationHarness()
})

type Kind = "observed" | "asserted"
type Cites = (messages: ModelMessage[]) => string[]

const admit = async (id: string, claim: string, kind: Kind = "observed") => ((await admitLines(harness.core, id, [{ claim, kind }])) as [BeliefRef])[0]
const looksFor = (query: string) => plan({ seed: "S1", queries: [query] })
const question = (evidence: string[]) => ({ about: "S1", ...ask(), against: evidence.at(-1), evidence })
const proposes = (other: string) =>
  answering(messages => [seedAnswer("S1", { comparison: "different", evidence: ["S1", keyOf(messages, other)], questions: [question(["S1", keyOf(messages, other)])] })])
const verdict = (kind: string, evidence: Cites = () => [], link: { kind: string; records: Cites } | null = null) => ({
  output: (messages: ModelMessage[]) => ({
    verdict: kind,
    rationale: "What the records show",
    evidence: evidence(messages),
    link: link && { kind: link.kind, records: link.records(messages) },
    missing: null,
    set_aside: [],
  }),
})
const repairOf = (run: { requests: { purpose?: unknown; messages: ModelMessage[] }[] }) => run.requests.find(({ purpose }) => purpose === "repair")?.messages[0]!.content

const SCHOOLS = "Lamp firmware for schools dims lamps after 5 minutes"
const OFFICES = "Lamp firmware for offices never dims lamps"

describe("a question that records on both sides raise", () => {
  const cases: { name: string; change: string; other: string; kind: Kind; link: string }[] = [
    { name: "two editions have different defaults", change: SCHOOLS, other: OFFICES, kind: "observed", link: "differs" },
    { name: "a configuration exceeds a documented limit", change: "Lamp controller now drives 90 lamps on one line", other: "Lamp line carries at most 60 lamps", kind: "asserted", link: "depends_on" },
    { name: "two implementations treat the same input differently", change: "Lamp schedule import skips broken rows", other: "Lamp schedule editor rejects broken rows", kind: "observed", link: "differs" },
    { name: "a change conflicts with what a person confirmed", change: "Lamp firmware for clinics dims lamps", other: "Lamp firmware for clinics must never dim lamps", kind: "asserted", link: "departs_from_rule" },
  ]
  test.each(cases.flatMap(own => (["investigate", "seekConflicts"] as const).map(role => ({ ...own, role }))))("$name: proposed by $role and approved", async ({ change, other, kind, link, role }) => {
    const against = await admit("other", other, kind)
    const seed = await admit("change", change)
    const { record, results } = await harness[role]([seed], [plan(), proposes(other)])
    expect(results[0]!.outputs).toMatchObject([{ type: "review", classification: "difference" }])
    expect(evidenceOf(record, { resultIndex: 0, outputIndex: 0 }).basis.premise_refs).toContainEqual(against)

    const stands = verdict("stands", undefined, { kind: link, records: messages => ["S1", keyOf(messages, other)] })
    const run = await harness.review(await harness.candidateOf(record), [plan(), stands])
    expect(run.requests.map(({ purpose }) => purpose)).toEqual(["planning", "judgment"])
    expect(run.result.disposition).toMatchObject({ decision: "approve", basis: { premise_refs: expect.arrayContaining([seed, against]) } })
    expect(run.calls.find(({ operation }) => operation === REVIEW)!.output).toMatchObject({ verdict: "stands", link: { kind: link } })
  })
})

describe("a difference that is no reason to ask", () => {
  test.each([
    ["an explicit exception", "Lamp firmware for schools dims lamps early on purpose"],
    ["what a person concluded for this scope", "Lamp firmware for schools should save power, so early dimming is right"],
  ])("because of %s: the proposal is refused, and the final review suppresses one with that record", async (_, reason) => {
    await admit("other", OFFICES)
    const explanation = await admit("explanation", reason, "asserted")
    const seed = await admit("change", SCHOOLS)
    const explained = (overrides: object = {}) => answering(messages => [seedAnswer("S1", { comparison: "explained", evidence: ["S1", keyOf(messages, reason)], ...overrides })])
    const quiet = await harness.investigate([seed], [looksFor(reason), explained({ questions: [question(["S1"])] }), explained()])
    expect(repairOf(quiet)).toContain("nothing is left to ask")
    expect(quiet.results).toMatchObject([{ status: "covered", outputs: [], basis: { premise_refs: [seed, explanation] } }])

    const { record } = await harness.investigate([seed], [plan(), proposes(OFFICES)])
    const run = await harness.review(await harness.candidateOf(record), [looksFor(reason), verdict("explained", messages => [keyOf(messages, reason)])])
    expect(run.result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [explanation] } })
  })

  // A missing record of a deployment or a test and another operation look the same to code: nothing comparable.
  test("because nothing bears on it: the proposal is refused, and no approval can name a link", async () => {
    await admit("other", OFFICES)
    const seed = await admit("change", SCHOOLS)
    const quiet = await harness.investigate([seed], [plan(), answers(seedAnswer("S1", { questions: [question(["S1"])] })), answers(seedAnswer("S1"))])
    expect(repairOf(quiet)).toContain("that no record exists is not a finding")
    expect(quiet.results).toEqual([{ seed, status: "covered", outputs: [] }])

    const { record } = await harness.investigate([seed], [plan(), proposes(OFFICES)])
    const run = await harness.review(await harness.candidateOf(record), [plan(), verdict("stands"), verdict("unsupported", () => ["S1"])])
    expect(repairOf(run)).toContain("needs a link that the records show")
    expect(run.result.disposition.decision).toBe("suppress")
  })
})

describe('the link "differs" needs a current factual record for each side', () => {
  const GUESS = "Lamp firmware for hotels probably dims lamps late"

  // The question rests on both variants, on the line behind the other one and on a conclusion that nobody confirmed.
  async function reviewWith(records: Cites) {
    await admit("other", OFFICES)
    const seed = await admit("change", SCHOOLS)
    const silent = answering(messages => [seedAnswer("S1", { comparison: "different", inferences: [inference(["S1", keyOf(messages, OFFICES)], { claim: GUESS })] })])
    await harness.commitJudgment((await harness.investigate([seed], [plan(), silent])).record)
    const { record } = await harness.investigate([seed], [
      plan(),
      calling(["read_source", { seeds: ["S1"], input: { source: "D1", lines: "L1" } }]),
      answering(messages => [seedAnswer("S1", { comparison: "different", questions: [question(["S1", "F1", keyOf(messages, GUESS), keyOf(messages, OFFICES)])] })]),
    ])
    const stands = verdict("stands", undefined, { kind: "differs", records })
    return harness.review(await harness.candidateOf(record), [plan(), stands, verdict("unsupported", () => ["S1"])])
  }

  test.each<[string, Cites]>([
    ["the line that a record was read from", messages => [keyOf(messages, OFFICES), keyOf(messages, `L1| ${OFFICES}`)]],
    ["a conclusion that nobody confirmed", messages => ["S1", keyOf(messages, GUESS)]],
  ])("and %s is none", async (_, records) => {
    const run = await reviewWith(records)
    expect(repairOf(run)).toContain('"differs" needs')
    expect(run.result.disposition.decision).toBe("suppress")
  })

  test("and the other variant is one", async () => {
    const run = await reviewWith(messages => ["S1", keyOf(messages, OFFICES)])
    expect(repairOf(run)).toBeUndefined()
    expect(run.result.disposition.decision).toBe("approve")
  })
})

test("every role that proposes or reviews is told what can raise a question, and that a missing record cannot", async () => {
  await admit("other", OFFICES)
  const seed = await admit("change", SCHOOLS)
  const proposed = await harness.investigate([seed], [plan(), proposes(OFFICES)])
  const sought = await harness.seekConflicts([seed], [plan(), proposes(OFFICES)])
  const reviewed = await harness.review(await harness.candidateOf(proposed.record), [plan(), verdict("unsupported", () => ["S1"])])
  for (const { requests } of [proposed, sought, reviewed]) {
    expect(requests[1]!.instructions).toContain("variants that behave differently in the same operation")
    expect(requests[1]!.instructions).toContain("a documented limit or capacity that the change exceeds or strains")
    expect(requests[1]!.instructions).toContain('supports only "I did not find X in this investigation"')
  }
  for (const { requests } of [proposed, sought]) expect(requests[1]!.instructions).toContain("A difference is not a defect unless a record that governs this case says so")
})
