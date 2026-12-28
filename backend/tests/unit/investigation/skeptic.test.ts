// SIMULATED model throughout: these tests check what the Skeptic may record when it looks for conflicts, not how well a
// model finds them.
import { beforeEach, describe, expect, test } from "bun:test"
import { type BeliefRef, evidenceOf, type ModelMessage, OperationErrorCode } from "@beliefloop/contracts"
import { createSkeptic, OUTCOME } from "../../../src/modules/investigation"
import { as } from "../../contract/examples"
import { simulatedExecution } from "../../doubles/execution"
import { admitLines, answering, answers, ask, calling, inference, investigationHarness, keyOf, plan, recordsIn, seedAnswer } from "../../investigation-harness"

const RULE = "Export files are deleted after 30 days"
const EXCEPTION = "Export files of the nightly job are kept for 60 days on purpose"
const JOB = "Nightly job keeps export files for 60 days"

let harness: ReturnType<typeof investigationHarness>
let rule: BeliefRef
let job: BeliefRef
beforeEach(async () => {
  harness = investigationHarness()
  ;[rule] = (await admitLines(harness.core, "handbook", [{ claim: RULE, kind: "asserted" }])) as [BeliefRef]
  ;[job] = (await admitLines(harness.core, "export-job", [{ claim: JOB }])) as [BeliefRef]
})

const question = (evidence: string[], overrides: object = {}) => ({ about: "S1", ...ask(), evidence, ...overrides })
const promptOf = ({ messages }: { messages: ModelMessage[] }) => messages[0]!.content as string

describe("a conflict", () => {
  test("is asked about on the board, with both sides in the evidence", async () => {
    const run = await harness.seekConflicts([job], [
      plan({ seed: "S1", queries: ["retention rule for export files"] }),
      answering(messages => [
        seedAnswer("S1", { comparison: "different", evidence: ["S1"], questions: [question([keyOf(messages, RULE)], { delivery: "notify" })] }),
      ]),
    ])
    const [result] = run.results
    // The model asked to notify and left the record in question out of the evidence. Both have only one right value.
    expect(result!.outputs).toMatchObject([
      { type: "review", classification: "difference", intent: { target: { ref: job }, delivery: "board" }, basis: { premise_refs: [job, rule] } },
    ])
    expect(run.requests).toHaveLength(2)
    expect(run.events.find(({ name }) => name === "judgment.recorded")).toBeDefined()
  })

  test("with one grounded side is sent back, and is not recorded if the repair does not ground it", async () => {
    const weak = seedAnswer("S1", { comparison: "different", questions: [question(["S1"])] })
    const run = await harness.seekConflicts([job], [plan(), answers(weak), answers(weak)])
    expect(run.results).toMatchObject([{ status: "unresolved", outputs: [] }])
    expect(run.requests[2]!.messages[0]!.content).toContain("two distinct Observed or Asserted Beliefs")
  })

  test("does not count an inference as a side", async () => {
    const first = await harness.investigate([job], [
      plan(),
      answering(messages => [seedAnswer("S1", { comparison: "different", inferences: [inference(["S1", keyOf(messages, RULE)], { claim: "Nightly export files outlive the rule" })] })]),
    ])
    const created = (await harness.commitJudgment(first.record))!.changes[0]!.belief
    const cites = (more: (messages: ModelMessage[]) => string[]) =>
      answering(messages => [seedAnswer("S1", { comparison: "different", questions: [question([keyOf(messages, "outlive the rule"), ...more(messages)])] })])
    const run = await harness.seekConflicts([job], [plan(), cites(() => []), cites(messages => [keyOf(messages, RULE)])])
    expect(run.requests.map(({ purpose }) => purpose)).toEqual(["planning", "judgment", "repair"])
    expect(evidenceOf(run.record, { resultIndex: 0, outputIndex: 0 }).basis.premise_refs).toEqual([job, created, rule])
  })

  test("in an inference needs its question", async () => {
    const silent = (messages: ModelMessage[]) => inference(["S1", keyOf(messages, RULE)])
    const run = await harness.seekConflicts([job], [
      plan(),
      answering(messages => [seedAnswer("S1", { comparison: "different", inferences: [silent(messages)] })]),
      answering(messages => [seedAnswer("S1", { comparison: "different", inferences: [{ ...silent(messages), ask: ask() }] })]),
    ])
    expect(run.requests[2]!.messages[0]!.content).toContain("must ask a question about every Belief it creates")
    expect(run.results[0]!.outputs.map(({ type }) => type)).toEqual(["inferred", "review"])
  })
})

test("a valid exception leaves nothing to ask, and asking all the same is refused", async () => {
  await admitLines(harness.core, "decision", [{ claim: EXCEPTION, kind: "asserted" }])
  const explained = (messages: ModelMessage[], overrides: object = {}) =>
    seedAnswer("S1", { comparison: "explained", rationale: "The nightly job has an exception", evidence: [keyOf(messages, EXCEPTION)], ...overrides })
  const run = await harness.seekConflicts([job], [
    plan(),
    answering(messages => [explained(messages, { questions: [question([keyOf(messages, RULE)])] })]),
    answering(messages => [explained(messages)]),
  ])
  expect(run.requests).toHaveLength(3)
  expect(run.results).toMatchObject([{ status: "covered", outputs: [], basis: { reason: "The nightly job has an exception" } }])
})

test("a search that finds nothing cannot become a question", async () => {
  const [login] = (await admitLines(harness.core, "login-page", [{ claim: "Login page shows blue banner" }])) as [BeliefRef]
  const asks = seedAnswer("S1", { questions: [question(["S1"], { question: "Who approved the blue banner?" })] })
  const run = await harness.seekConflicts([login], [plan(), answers(asks), answers(seedAnswer("S1"))])
  expect(run.requests[2]!.messages[0]!.content).toContain("that no record exists is not a finding")
  expect(run.results).toEqual([{ seed: login, status: "covered", outputs: [] }])
})

test("the Skeptic sees when a record was made and the Investigator is told what it always was", async () => {
  const steps = () => [plan(), answers(seedAnswer("S1"))]
  const skeptic = await harness.seekConflicts([job], steps())
  const investigator = await harness.investigate([job], steps())
  expect(recordsIn(skeptic.requests[1]!.messages)[0]).toHaveProperty("recorded")
  expect(recordsIn(investigator.requests[1]!.messages)[0]).not.toHaveProperty("recorded")
  expect(skeptic.requests[1]!.instructions).not.toBe(investigator.requests[1]!.instructions)
  expect(promptOf(skeptic.requests[1]!)).not.toContain("Question to check")
})

test("it works with the stable operations alone and with a capability that it learns of in the run", async () => {
  const capability = {
    name: "atlas.related",
    description: "Lists related records",
    input_schema: { type: "object" },
    invoke: async () => ({ projection: "atlas", checkpoint: 1, status: "ready" as const, coverage: "All", limitations: [], hits: [rule] }),
  }
  const alone = await harness.seekConflicts([job], [plan(), answers(seedAnswer("S1"))])
  const offered = await harness.seekConflicts([job], [plan(), calling(["atlas_related", { seeds: ["S1"], input: {} }]), answers(seedAnswer("S1"))], { capabilities: [capability] })
  expect(alone.requests[1]!.tools.map(({ name }) => name)).toEqual(["search", "get", "read_source"])
  expect(offered.calls.find(({ operation }) => operation === "read.invoke")).toMatchObject({ input: { capability: "atlas.related" }, failure: null })
  expect(offered.calls.find(({ operation }) => operation === OUTCOME)!.input).toMatchObject({ termination: "answered", rounds: 1 })
})

test("a run of another role is refused before anything is read", async () => {
  const context = simulatedExecution({ taskId: "wrong", ...as("investigator"), trace: harness.trace })
  const nothing = {} as any
  await expect(createSkeptic({ read: nothing, gateway: nothing }).investigate({ seeds: [job], minWatermark: 0 }, context)).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  expect(harness.trace.eventsOf(context.runId)).toEqual([])
})
