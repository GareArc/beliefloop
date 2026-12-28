// SIMULATED model and search. These tests check which outcome of a Seed follows from an answer: covered, unresolved or
// aligned. Whether a real model gives the right answer is measured by scripts/eval-investigator-outcomes.ts.
import { beforeEach, expect, test } from "bun:test"
import { type BeliefRef, createsOf, ReadStatus } from "@beliefloop/contracts"
import { OUTCOME, RETRIEVE } from "../../../src/modules/investigation"
import outcomes from "../../../evals/investigator/outcomes.json"
import expectations from "../../../evals/investigator/outcomes-expectations.json"
import { admitLines, answering, answers, ask, calling, investigationHarness, keyOf, plan, seedAnswer } from "../../investigation-harness"

const DAYTIME = "Batch jobs start by day only if a run takes less than ten minutes"
const DELETION = "Files with passenger names are deleted after 30 days"
const AGREEMENT = "Files with passenger names for the port authority are kept for a year"

let harness: ReturnType<typeof investigationHarness>
let deletion: BeliefRef
let agreement: BeliefRef
beforeEach(async () => {
  harness = investigationHarness()
  ;[, deletion, agreement] = (await admitLines(harness.core, "handbook", [
    { claim: DAYTIME, kind: "asserted" },
    { claim: DELETION, kind: "asserted" },
    { claim: AGREEMENT, kind: "asserted" },
  ])) as [BeliefRef, BeliefRef, BeliefRef]
})

const observe = async (claim: string) => (await admitLines(harness.core, "change", [{ claim }]))[0]!
const outcomeOf = (run: { calls: { operation: string; output: any }[] }) => run.calls.find(({ operation }) => operation === OUTCOME)!.output.seeds

test("a rule that applies and a missing measurement leave the Seed unresolved, with the measurement named and nobody asked", async () => {
  const seed = await observe("Batch jobs for berths start at 14:00")
  const run = await harness.investigate([seed], [
    plan(),
    answering(messages => [
      seedAnswer("S1", { comparison: "insufficient", rationale: "The start is allowed only for short runs", evidence: ["S1", keyOf(messages, DAYTIME)], unknown: "How long a run takes" }),
    ]),
  ])
  expect(run.results).toEqual([{ seed, status: "unresolved", reason: "The start is allowed only for short runs Not established: How long a run takes", outputs: [] }])
  expect(createsOf(run.record)).toEqual([])
})

test("a completed check with nothing to report is covered, and what it could not establish does not change that", async () => {
  const seed = await observe("Files are compressed with zstd")
  const unknown = "Who approved it, and whether an installation overrides it"
  const run = await harness.investigate([seed], [plan(), answers(seedAnswer("S1", { unknown }))])
  expect(run.results).toEqual([{ seed, status: "covered", outputs: [] }])
  expect(JSON.stringify(run.events)).toContain(unknown)
})

test("only a named rule that applies makes a covered Seed aligned, also beside something that is not known", async () => {
  const seed = await observe("Files with passenger names of the check-in are deleted after 21 days")
  const consistent = (rule: string | null) =>
    answering(messages => {
      const key = keyOf(messages, DELETION)
      return [seedAnswer("S1", { comparison: "consistent", rationale: "21 days are within 30", evidence: ["S1", key], rule: rule && key, unknown: "Who asked for it" })]
    })
  const aligned = await harness.investigate([seed], [plan(), consistent("named")])
  expect(aligned.results).toMatchObject([{ status: "covered", assessment: "aligned", basis: { premise_refs: [seed, deletion], reason: expect.stringContaining("Who asked for it") } }])
  const plain = await harness.investigate([seed], [plan(), consistent(null)])
  expect(plain.results).toMatchObject([{ status: "covered", outputs: [] }])
  expect(plain.results[0]).not.toHaveProperty("assessment")
})

test("a difference that an authorized exception accounts for is covered, with the exception as its evidence", async () => {
  const seed = await observe("Files with passenger names for the port authority are kept for 12 months")
  const run = await harness.investigate([seed], [
    plan(),
    answering(messages => [seedAnswer("S1", { comparison: "explained", rationale: "The agreement covers this list", evidence: [keyOf(messages, AGREEMENT)] })]),
  ])
  expect(run.results).toMatchObject([{ status: "covered", outputs: [], basis: { premise_refs: [agreement] } }])
  expect(run.results[0]).not.toHaveProperty("assessment")
})

test("evidence about something else neither aligns a Seed nor leaves it open", async () => {
  const seed = await observe("Files with menus are deleted after 5 days")
  const run = await harness.investigate([seed], [
    plan(),
    answering(messages => {
      const key = keyOf(messages, DELETION)
      return [seedAnswer("S1", { rationale: "The rule is about passenger names", rule: key, set_aside: [{ key, why: "Another kind of file" }] })]
    }),
  ])
  expect(run.results).toEqual([{ seed, status: "covered", outputs: [] }])
  expect(outcomeOf(run)[0].evidence).toContainEqual({ key: expect.any(String), belief: deletion, use: "omitted", why: "Another kind of file" })
})

test("a source that cannot be read leaves the Seed unresolved if the decision depends on it, and the failed read is recorded", async () => {
  const seed = await observe("Batch jobs for berths start at 14:00")
  const run = await harness.investigate(
    [seed],
    [
      plan(),
      calling(["read_source", { seeds: ["S1"], input: { source: "D1" } }]),
      answers(seedAnswer("S1", { comparison: "insufficient", rationale: "The handbook could not be read", unknown: "Which limit it names" })),
    ],
    { read: own => ({ ...own, readSource: async () => ({ status: ReadStatus.NotFound }) }) },
  )
  expect(run.results).toMatchObject([{ status: "unresolved", reason: expect.stringContaining("Which limit it names"), outputs: [] }])
  const read = run.calls.find(({ operation, input }) => operation === RETRIEVE && input.tool === "read_source")
  expect(read!.output).toMatchObject({ status: "rejected", problem: expect.stringContaining("does not exist") })
})

test("a search that could not answer supports neither a finding of nothing nor an alignment", async () => {
  const seed = await observe("Files with passenger names of the check-in are deleted after 21 days")
  harness.simulated.unavailable = true
  const nothing = await harness.investigate([seed], [plan(), answers(seedAnswer("S1"))])
  expect(nothing.results).toMatchObject([{ status: "unresolved", outputs: [] }])
  const agreeing = await harness.investigate([seed, deletion], [
    plan(),
    calling(["get", { seeds: ["S1"], input: { keys: ["S2"] } }]),
    answers(seedAnswer("S1", { comparison: "consistent", evidence: ["S1", "S2"], rule: "S2" }), seedAnswer("S2")),
  ])
  expect(agreeing.results).toMatchObject([{ status: "covered", basis: { premise_refs: [seed, deletion] } }, { status: "unresolved" }])
  expect(agreeing.results[0]).not.toHaveProperty("assessment")
})

test("a shown difference keeps its question although another aspect is not known, and an open Seed beside it stays open", async () => {
  const seed = await observe("Batch jobs for the lounge start at 13:00 and keep files with passenger names for 90 days")
  const [berths] = (await admitLines(harness.core, "berths", [{ claim: "Batch jobs for berths start at 14:00" }])) as [BeliefRef]
  const run = await harness.investigate([seed, berths], [
    plan(),
    calling(["search", { seeds: ["S1", "S2"], input: { text: "batch jobs files passenger names" } }]),
    answering(messages => {
      const rule = keyOf(messages, DELETION)
      return [
        seedAnswer("S1", {
          comparison: "different",
          rationale: "90 days are more than 30",
          evidence: ["S1", rule],
          unknown: "How long a run takes",
          questions: [{ about: "S1", ...ask({ question: "Is the longer period intended?" }), against: rule, evidence: ["S1", rule] }],
        }),
        seedAnswer("S2", { comparison: "insufficient", rationale: "The start is allowed only for short runs", unknown: "How long a run takes" }),
      ]
    }),
  ])
  expect(run.results).toMatchObject([
    { status: "covered", outputs: [{ type: "review", classification: "difference", basis: { premise_refs: expect.arrayContaining([seed, deletion]) } }] },
    { status: "unresolved", outputs: [] },
  ])
})

test("every development case of the outcomes has an expectation", () => {
  expect(Object.keys(expectations.cases)).toEqual(outcomes.cases.map(({ id }) => id))
})
