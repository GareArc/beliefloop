// SIMULATED model: a test writes every answer. These tests check that each role is told the same about a rule that permits
// several behaviors, and what code records from the proposal to the disposition. Whether a model follows it is for
// `bun run eval:skeptic` and scripts/eval-investigator-outcomes.ts.
import { beforeEach, expect, test } from "bun:test"
import { type BeliefRef, evidenceOf, type ModelMessage } from "@beliefloop/contracts"
import { INVESTIGATOR, REVIEWER, SKEPTIC } from "../../../src/modules/investigation/prompts"
import { admitLines, answering, ask, investigationHarness, keyOf, plan, seedAnswer } from "../../investigation-harness"

const CHOICE = "Lamp firmware may dim lamps early or never, as each edition likes"
const OFFICES = "Lamp firmware for offices never dims lamps"
const SCHOOLS = "Lamp firmware for schools dims lamps after 5 minutes"

let harness: ReturnType<typeof investigationHarness>
let choice: BeliefRef
let offices: BeliefRef
let seed: BeliefRef
beforeEach(async () => {
  harness = investigationHarness()
  const admit = async (id: string, claim: string, kind: "observed" | "asserted") => ((await admitLines(harness.core, id, [{ claim, kind }])) as [BeliefRef])[0]
  choice = await admit("guide", CHOICE, "asserted")
  offices = await admit("offices", OFFICES, "observed")
  seed = await admit("change", SCHOOLS, "observed")
})

const proposes = answering(messages => {
  const evidence = ["S1", keyOf(messages, CHOICE), keyOf(messages, OFFICES)]
  return [seedAnswer("S1", { comparison: "different", evidence, questions: [{ about: "S1", ...ask(), against: evidence[2], evidence }] })]
})
const verdict = (kind: string, evidence: string, link: string | null) => ({
  output: (messages: ModelMessage[]) => ({
    verdict: kind,
    rationale: "What the records show",
    evidence: [keyOf(messages, evidence)],
    link: link && { kind: link, records: ["S1", keyOf(messages, OFFICES)] },
    missing: null,
    set_aside: [],
  }),
})

test("every role is told the same about a rule that permits several behaviors", () => {
  for (const { instructions } of [INVESTIGATOR, SKEPTIC, REVIEWER]) {
    expect(instructions).toContain("A rule that permits several behaviors shows only that none of them is a violation.")
    expect(instructions).toContain("neither explains nor settles their difference")
    expect(instructions).toContain("depends on its consequence")
  }
  for (const { instructions } of [INVESTIGATOR, SKEPTIC]) expect(instructions).toContain("covers this very case, not a general permission, accounts for it")
  expect(REVIEWER.instructions).toContain("A general permission is no such record")
  expect(REVIEWER.instructions).toContain("the question calls something a violation that a rule permits")
})

test.each(["investigate", "seekConflicts"] as const)("a difference beside a permission can be asked about by %s and approved, with the permission in the evidence", async role => {
  const { record, results } = await harness[role]([seed], [plan(), proposes])
  expect(results[0]!.outputs).toMatchObject([{ type: "review", classification: "difference" }])
  expect(evidenceOf(record, { resultIndex: 0, outputIndex: 0 }).basis.premise_refs).toEqual(expect.arrayContaining([seed, offices, choice]))
  const { result } = await harness.review(await harness.candidateOf(record), [plan(), verdict("stands", CHOICE, "differs")])
  expect(result.disposition).toMatchObject({ decision: "approve", basis: { premise_refs: expect.arrayContaining([seed, offices, choice]) } })
})

test("a question that calls the permitted behavior a violation can be suppressed as unsupported, with the permission as its ground", async () => {
  const { record } = await harness.investigate([seed], [plan(), proposes])
  const { result } = await harness.review(await harness.candidateOf(record), [plan(), verdict("unsupported", CHOICE, null)])
  expect(result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [choice] } })
})
