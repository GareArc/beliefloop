// SIMULATED model throughout: these tests check what the final review reopens, requires, derives and records, not how well
// a model judges a question.
import { beforeEach, describe, expect, test } from "bun:test"
import {
  ActorKind,
  type BeliefRef,
  beliefKey,
  type CandidateReview,
  type CognitiveRead,
  isAnsweredSearch,
  type ModelMessage,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  SourceRef,
  type Ticket,
  ticketContent,
  TraceEventName,
} from "../../../contracts"
import { createCandidateReviewer, REVIEW } from "../../../src/modules/investigation"
import { as, draft } from "../../contract/examples"
import { simulatedExecution } from "../../doubles/execution"
import type { ScriptedStep } from "../../doubles/model"
import { admitLines, answering, ask, calling, inference, investigationHarness, keyOf, plan, recordsIn, seedAnswer } from "../../investigation-harness"

const RULE = "Export files are deleted after 30 days"
const JOB = "Nightly job keeps export files for 60 days"
const CONCLUSION = "Nightly export files outlive the documented period"
// Shares no word with the premises, so that only a query with other words finds it.
const FIX = "Retention setting was lowered again"
const EXCEPTION = "Export files of the nightly job may stay for 60 days"
const UNRELATED = "Export files for the auditors are kept for 90 days"

let harness: ReturnType<typeof investigationHarness>
let rule: BeliefRef
let job: BeliefRef
let input: CandidateReview
let conclusion: BeliefRef

beforeEach(async () => {
  harness = investigationHarness()
  ;[rule] = (await admitLines(harness.core, "handbook", [{ claim: RULE, kind: "asserted" }])) as [BeliefRef]
  ;[job] = (await admitLines(harness.core, "export-job", [{ claim: JOB }])) as [BeliefRef]
  input = await propose()
  conclusion = input.commit!.changes[0]!.after
})

// A question of the Investigator about its own inference, which rests on the job, the rule and the line behind the rule.
async function propose(): Promise<CandidateReview> {
  const { record } = await harness.investigate([job], [
    plan(),
    calling(["read_source", { seeds: ["S1"], input: { source: "D2", lines: "L1" } }]),
    answering(messages => [
      seedAnswer("S1", { comparison: "different", inferences: [inference(["S1", keyOf(messages, RULE), "F1"], { claim: CONCLUSION, ask: ask() })] }),
    ]),
  ])
  return harness.candidateOf(record)
}

const LINK = { kind: "departs_from_rule", records: [] as string[] }
const verdict = (kind: string, evidence: string[] = [], overrides: object = {}) => ({ verdict: kind, rationale: "The job keeps files longer than the rule says", evidence, missing: null, set_aside: [], ...overrides })
const linked = (messages: ModelMessage[]) => ({ link: { ...LINK, records: ["S1", keyOf(messages, RULE)] } })
const says = (kind: string, cites: (messages: ModelMessage[]) => string[] = () => [], overrides: object = {}) => ({
  output: (messages: ModelMessage[]) => verdict(kind, cites(messages), { ...(kind === "stands" && linked(messages)), ...overrides }),
})
const looksFor = (...queries: string[]) => plan({ seed: "S1", queries })
const retire = async (target: BeliefRef, reason: string) => {
  const dream = as(ActorKind.Dream)
  const result = await harness.core.commit({ operation_id: `retire-${beliefKey(target)}`, ...dream, causes: [], mutations: [{ type: MutationType.Retire, target, reason }] }, dream)
  if (result.status !== MutationStatus.Committed) throw new Error(result.status)
  return result.commit.changes[0]!.after
}
const outcomeOf = (run: { calls: { operation: string; input: any; output: any }[] }) => run.calls.find(({ operation }) => operation === REVIEW)!
const named = (run: { events: { name: string }[] }, name: string) => run.events.filter(event => event.name === name)

describe("an approval", () => {
  test("rests on everything that the candidate rests on, reopened, and on an answered search", async () => {
    const run = await harness.review(input, [looksFor("shorter retention"), says("stands")])
    const { disposition, trace } = run.result
    expect(disposition).toMatchObject({
      decision: "approve",
      candidate: input.candidate,
      basis: { premise_refs: [job, rule], source_refs: [{ locator: "L1" }], reason: "The job keeps files longer than the rule says" },
    })
    const reads = disposition.reads.map(({ runId, sequence }) => {
      expect(runId).toBe(run.context.runId)
      return run.events[sequence]!
    })
    const opened = reads.flatMap(({ data }: any) => (data.output.value?.belief ? [beliefKey({ belief_id: data.output.value.belief.id, revision: 1 })] : []))
    expect(opened).toEqual(expect.arrayContaining([job, rule, conclusion].map(beliefKey)))
    expect(reads.filter(isAnsweredSearch).length).toBeGreaterThan(0)
    // The recorder accepted it, and the contract can make a Ticket of it.
    expect(run.events[trace.sequence]).toMatchObject({ name: TraceEventName.DispositionRecorded, data: disposition })
    const content = ticketContent({ record: input.recorded.record, proposer: input.commit!.actor, commit: input.commit, approval: run.result })
    expect(content).toMatchObject({ proposer: { kind: "investigator" }, target: conclusion, approval: trace })
  })

  test("searches in the words of the question and of its own plan", async () => {
    const run = await harness.review(input, [looksFor("shorter retention"), says("stands")])
    const searches = run.calls.filter(({ operation }) => operation === "read.search").map(({ input }) => input.text)
    expect(searches).toContain("Is the longer period intended?")
    expect(searches).toContain("shorter retention")
  })

  test("adopts no retired record, because publication would refuse that", async () => {
    const [old] = (await admitLines(harness.core, "old-handbook", [{ claim: "Export files were once deleted after 10 days", kind: "asserted" }])) as [BeliefRef]
    await retire(old, "Superseded")
    const cites = says("stands", messages => [keyOf(messages, RULE), keyOf(messages, "once deleted")])
    const run = await harness.review(input, [plan(), calling(["search", { seeds: ["S1"], input: { text: "once deleted export files", include_retired: true } }]), cites])
    expect(run.result.disposition).toMatchObject({ decision: "approve", basis: { premise_refs: [job, rule] } })
  })

  test("can go to a question of a Skeptic, and no less strictly", async () => {
    const { record } = await harness.seekConflicts([job], [
      plan(),
      answering(messages => [seedAnswer("S1", { comparison: "different", questions: [{ about: "S1", ...ask(), evidence: [keyOf(messages, RULE)] }] })]),
    ])
    const run = await harness.review(await harness.candidateOf(record, ActorKind.Skeptic), [plan(), says("stands")])
    expect(run.result.disposition).toMatchObject({ decision: "approve", basis: { premise_refs: [job, rule] } })
  })
})

describe("a question stands only on what records show", () => {
  const link = (kind: string, records: (messages: ModelMessage[]) => string[]) => ({
    output: (messages: ModelMessage[]) => verdict("stands", [], { link: { kind, records: records(messages) } }),
  })
  test.each([
    ["nothing but a missing explanation", says("stands", undefined, { link: null }), "needs a link that the records show"],
    ["one side of a contradiction", link("contradicts", () => ["S1"]), "needs a record for each side"],
    ["a rule that no record states", link("departs_from_rule", messages => ["S1", keyOf(messages, CONCLUSION)]), "needs an asserted record that states the rule"],
    ["a record that does not exist", link("depends_on", () => ["S1", "B99"]), "B99 is no evidence you were shown"],
  ])("and not on %s", async (_, step, problem) => {
    const run = await harness.review(input, [plan(), step, says("unsupported", messages => ["S1", keyOf(messages, RULE)])])
    expect(run.requests[2]!.messages[0]!.content).toContain(problem)
    expect(run.result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [job, rule] } })
  })

  test("which can be one record with two readings", async () => {
    const run = await harness.review(input, [plan(), link("ambiguous", messages => [keyOf(messages, RULE)])])
    expect(run.result.disposition.decision).toBe("approve")
    expect(outcomeOf(run).output.link).toMatchObject({ kind: "ambiguous" })
  })
})

describe("counterevidence outside the premises", () => {
  test("is found although both premises are still Active, and suppresses the question", async () => {
    const [fix] = (await admitLines(harness.core, "later-change", [{ claim: FIX }])) as [BeliefRef]
    const run = await harness.review(input, [looksFor("setting lowered"), says("outdated", messages => [keyOf(messages, FIX), "S1"])])
    expect(run.result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [fix, job] } })
    expect(outcomeOf(run).output).toMatchObject({ verdict: "outdated", decision: "suppress" })
    expect(outcomeOf(run).output.evidence).toContainEqual({ key: expect.any(String), belief: fix, use: "adopted" })
  })

  test("such as an exception explains the case", async () => {
    const [exception] = (await admitLines(harness.core, "decision", [{ claim: EXCEPTION, kind: "asserted" }])) as [BeliefRef]
    const run = await harness.review(input, [plan(), says("explained", messages => [keyOf(messages, EXCEPTION)])])
    expect(run.result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [exception] } })
  })

  test("that covers another case is set aside with its reason, and the question stands", async () => {
    const [unrelated] = (await admitLines(harness.core, "auditors", [{ claim: UNRELATED, kind: "asserted" }])) as [BeliefRef]
    const aside = (messages: ModelMessage[]) => verdict("stands", [], { ...linked(messages), set_aside: [{ key: keyOf(messages, UNRELATED), why: "It is only about the auditors" }] })
    const run = await harness.review(input, [plan(), { output: aside }])
    expect(run.result.disposition.decision).toBe("approve")
    expect(outcomeOf(run).output.evidence).toContainEqual({ key: expect.any(String), belief: unrelated, use: "omitted", why: "It is only about the auditors" })
  })

  test("must be a record outside the evidence of the question to make it outdated", async () => {
    const own = says("outdated", messages => [keyOf(messages, RULE)])
    const run = await harness.review(input, [plan(), own, says("stands")])
    expect(run.requests[2]!.purpose).toBe("repair")
    expect(run.requests[2]!.messages[0]!.content).toContain("that the question does not rest on")
    expect(run.result.disposition.decision).toBe("approve")
  })

  test("cannot be an inference that nobody confirmed", async () => {
    const run = await harness.review(input, [plan(), says("explained", messages => [keyOf(messages, CONCLUSION)]), says("explained", messages => [keyOf(messages, CONCLUSION)])])
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining("no usable answer") })
  })
})

describe("a question that an open Ticket may already ask", () => {
  const ticket = (id: string, question: string): Ticket => ({
    id,
    candidate: { operationId: `op-${id}`, output: { resultIndex: 0, outputIndex: 0 } },
    proposer: as(ActorKind.Skeptic).actor,
    target: job,
    question,
    reason: "The rule names a shorter period",
    classification: "difference",
    delivery: "board",
    basis: { source_refs: [], premise_refs: [job, rule], reason: "60 days against 30" },
    reads: [],
    approval: { runId: `run-${id}`, sequence: 1 },
    tags: [],
    publishedAt: "2026-01-01T00:00:00.000Z",
  })
  const related = () => [ticket("ticket-disk", "Is there enough space for 60 days?"), ticket("ticket-period", "Was the period of 60 days approved?")]
  const compares = (overrides: object = {}) => ({
    output: { asks: "Whether 60 days are meant", closest: "T2", full_answer: "Whether 60 days are meant, who decided it, and what has to be corrected", left_open: null, verdict: "repeated", why: "Both ask whether 60 days are meant.", ...overrides },
  })
  const comparedIn = (run: Awaited<ReturnType<typeof harness.review>>) => outcomeOf(run).input.compared

  test("is suppressed as its repetition, before any search, and names it", async () => {
    const run = await harness.review({ ...input, related: related() }, [compares()])
    expect(run.requests).toHaveLength(1)
    const prompt = run.requests[0]!.messages[0]!.content
    expect(prompt).toContain("Is there enough space for 60 days?")
    expect(prompt).toContain("Is the longer period intended?")
    // Neither the model nor the reason needs an ID, but the record does.
    expect(prompt).not.toContain("ticket-period")
    expect(run.result.disposition).toMatchObject({
      decision: "suppress",
      repeats: "ticket-period",
      basis: { premise_refs: [job, rule, conclusion], reason: `The open Ticket ticket-period already asks this: "Was the period of 60 days approved?" Both ask whether 60 days are meant.` },
    })
    expect(outcomeOf(run)).toMatchObject({ input: { compared: { tickets: ["ticket-disk", "ticket-period"], repeats: "ticket-period", skipped: null } }, output: { verdict: "repeated" } })
  })

  test.each<[string, ScriptedStep, object]>([
    ["the model finds it distinct", compares({ verdict: "distinct", left_open: "Who has to change the rule" }), { closest: "ticket-period", leftOpen: "Who has to change the rule" }],
    ["something stays open, whatever the verdict says", compares({ left_open: "Who has to change the rule" }), { closest: "ticket-period" }],
    ["the model names no Ticket that it was given", compares({ closest: "T9" }), { closest: null }],
    ["the model names none", compares({ closest: null }), { closest: null }],
    ["the answer cannot be used", { error: OperationErrorCode.MalformedOutput }, { skipped: "malformed_output" }],
    ["the model refuses", { error: OperationErrorCode.Refused }, { skipped: "refused" }],
  ])("is checked like any other if %s", async (_, step, compared) => {
    const run = await harness.review({ ...input, related: related() }, [step, plan(), says("stands")])
    expect(run.result.disposition.decision).toBe("approve")
    expect(run.result.disposition).not.toHaveProperty("repeats")
    expect(comparedIn(run)).toMatchObject({ repeats: null, ...compared })
  })

  test("costs no comparison if no related Ticket is open", async () => {
    const run = await harness.review({ ...input, related: [] }, [plan(), says("stands")])
    expect(comparedIn(run)).toMatchObject({ tickets: [], repeats: null })
  })

  test("is tried again after an outage of the comparison", async () => {
    const failed = await harness.review({ ...input, related: related() }, [{ error: OperationErrorCode.Unavailable }]).catch(error => error)
    expect(failed).toMatchObject({ code: OperationErrorCode.Unavailable })
    expect(named(failed, TraceEventName.DispositionRecorded)).toEqual([])
  })
})

describe("without a call of the model", () => {
  test.each(["premise", "target"])("a retired %s suppresses the question for good", async which => {
    const target = which === "premise" ? rule : conclusion
    const retired = await retire(target, "The handbook changed")
    const run = await harness.review(input, [])
    expect(run.result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [target, retired], reason: expect.stringContaining("was retired: The handbook changed") } })
    expect(outcomeOf(run)).toMatchObject({ input: { termination: "decided_by_rule" }, output: { verdict: null } })
  })

  test("an index that cannot answer leaves the check incomplete", async () => {
    harness.simulated.unavailable = true
    const run = await harness.review(input, [])
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining("could not be answered") })
  })

  test("a budget that is used up leaves the check incomplete", async () => {
    const run = await harness.review(input, [], { budget: { maxModelCalls: 0 } })
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining("budget") })
  })

  test("evidence that cannot be shown in full leaves the check incomplete", async () => {
    const cut = (read: CognitiveRead): CognitiveRead => ({
      ...read,
      readSource: async (ref, options) => {
        const found = await read.readSource(ref, options)
        return found.status === "ok" ? { ...found, value: { ...found.value, complete: false } } : found
      },
    })
    const run = await harness.review(input, [], { read: cut })
    const [source] = input.recorded.record.results[0]!.outputs.flatMap(output => (output.type === "inferred" ? output.draft.basis.source_refs : [])) as [SourceRef]
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining(source.source_id) })
  })
})

describe("an incomplete check", () => {
  test("a search of the model that is not answered turns its approval into a recheck", async () => {
    const failsOnce = (read: CognitiveRead): CognitiveRead => ({
      ...read,
      search: async (query, scope) => {
        harness.simulated.unavailable = query.text === "a later change"
        return read.search(query, scope)
      },
    })
    const steps = [plan(), calling(["search", { seeds: ["S1"], input: { text: "a later change" } }]), says("stands")]
    const run = await harness.review(input, steps, { read: failsOnce })
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining("could not be answered") })
  })

  test("a search that found nothing is answered, and supports an approval but no claim", async () => {
    const run = await harness.review(input, [looksFor("zebra"), says("stands", undefined, { missing: "I did not find who chose 60 days" })])
    expect(run.calls.filter(({ operation, input }) => operation === "read.search" && input.text === "zebra")[0]!.output.hits).toEqual([])
    expect(run.result.disposition).toMatchObject({ decision: "approve", basis: { reason: expect.stringContaining("Not established: I did not find who chose 60 days") } })
  })

  test("the model can say what is missing", async () => {
    const run = await harness.review(input, [plan(), says("incomplete", undefined, { missing: "The decision could not be opened" })])
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining("The decision could not be opened") })
  })

  test.each([
    ["refuses", [{ error: OperationErrorCode.Refused }], "refused"],
    ["is cut off twice", [{ error: OperationErrorCode.TruncatedOutput }, { error: OperationErrorCode.TruncatedOutput }], "no usable answer"],
    ["runs out of budget", [{ error: OperationErrorCode.BudgetExhausted }], "budget ran out"],
  ])("a model that %s gives a recheck", async (_, steps, reason) => {
    const run = await harness.review(input, [plan(), ...steps])
    expect(run.result.disposition).toMatchObject({ decision: "recheck", reason: expect.stringContaining(reason) })
    expect(named(run, TraceEventName.DispositionRecorded)).toHaveLength(1)
  })

  test("an answer that was cut off once is asked for again, shorter", async () => {
    const run = await harness.review(input, [plan(), { error: OperationErrorCode.TruncatedOutput }, says("stands")])
    expect(run.requests[2]!.messages[0]!.content).toContain("cut off")
    expect(run.result.disposition.decision).toBe("approve")
  })

  test("an outage rejects and records no disposition", async () => {
    const failed = await harness.review(input, [plan(), { error: OperationErrorCode.Unavailable }]).catch(error => error)
    expect(failed).toMatchObject({ code: OperationErrorCode.Unavailable })
    expect(named(failed, TraceEventName.DispositionRecorded)).toEqual([])
  })

  test("a deadline rejects and records no disposition", async () => {
    const abort = new AbortController()
    const late = new OperationError(OperationErrorCode.Timeout, "Too late")
    const failed = await harness.review(input, [plan(), { output: () => (abort.abort(late), verdict("stands")) }], { signal: abort.signal }).catch(error => error)
    expect(failed).toMatchObject({ code: OperationErrorCode.Timeout })
    expect(named(failed, TraceEventName.DispositionRecorded)).toEqual([])
  })
})

test("a record that the model never opened supports no verdict, until it was opened", async () => {
  const claims = Array.from({ length: 9 }, (_, index) => ({ claim: `Export note ${index} about files of the nightly job` }))
  await admitLines(harness.core, "notes", claims)
  let unopened = ""
  const guesses = {
    output: (messages: ModelMessage[]) => {
      const shown = recordsIn(messages).map(({ key }) => key)
      unopened = Array.from({ length: 40 }, (_, index) => `B${index + 1}`).find(key => !shown.includes(key))!
      return verdict("explained", [unopened])
    },
  }
  const run = await harness.review(input, [plan(), guesses, says("explained", () => ["B99"])])
  expect(run.requests[2]!.messages[0]!.content).toContain(`${unopened} was not opened`)
  // The repair names something that does not exist, so nothing is suppressed on its word.
  expect(run.result.disposition.decision).toBe("recheck")
})

test("a premise beneath an older conclusion is opened with its retirement", async () => {
  const investigator = as(ActorKind.Investigator)
  const [older] = (await admitLines(harness.core, "older", [{ claim: "Archive space is short", kind: "asserted" }])) as [BeliefRef]
  const inferred = draft({ kind: "inferred", subject: "Archive", claim: "Archive needs shorter periods", basis: { source_refs: [], premise_refs: [older], reason: "Little space" } })
  const made = await harness.core.commit({ operation_id: "earlier", ...investigator, causes: [], mutations: [{ type: "create", draft: inferred }] }, investigator)
  const { after } = (made as Extract<typeof made, { status: "committed" }>).commit.changes[0]!
  const { record } = await harness.investigate([job], [
    plan({ seed: "S1", queries: ["Archive needs shorter periods"] }),
    answering(messages => [seedAnswer("S1", { comparison: "different", questions: [{ about: "S1", ...ask(), evidence: [keyOf(messages, "Archive needs")] }] })]),
  ])
  await retire(older, "The archive was extended")
  const run = await harness.review(await harness.candidateOf(record), [plan(), says("unsupported", messages => [keyOf(messages, "Archive needs"), keyOf(messages, "Archive space")])])
  expect(recordsIn(run.requests[1]!.messages)).toContainEqual(expect.objectContaining({ state: "retired", retired_because: "The archive was extended" }))
  expect(run.result.disposition).toMatchObject({ decision: "suppress", basis: { premise_refs: [after, older] } })
})

test("a review records one disposition and nothing that could be reviewed in turn", async () => {
  const run = await harness.review(input, [looksFor("shorter retention"), calling(["search", { seeds: ["S1"], input: { text: "exceptions" } }]), says("stands")])
  expect(named(run, TraceEventName.DispositionRecorded)).toHaveLength(1)
  expect(named(run, TraceEventName.JudgmentRecorded)).toEqual([])
  expect(run.requests[1]!.tools.map(({ name }) => name)).toEqual(["search", "get", "read_source"])
  // A disposition is no judgment, so it cannot be handed in as a candidate either.
  expect(await harness.trace.findJudgment(run.context.taskId)).toEqual({ status: "not_found" })
  const again = { ...input, candidate: { ...input.candidate, operationId: run.context.taskId } }
  await expect(harness.review(again, [])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
})

test("the trace names the reviewer apart from the proposer, and the judgment that was reviewed", async () => {
  const run = await harness.review(input, [plan(), says("stands")])
  expect(outcomeOf(run).input).toMatchObject({
    candidate: input.candidate,
    judgment: input.recorded.trace,
    proposer: { kind: "investigator" },
    reviewer: { kind: "skeptic" },
    termination: "answered",
  })
  // The recorded judgment is as it was.
  expect(await harness.trace.findJudgment(input.candidate.operationId)).toMatchObject({ value: input.recorded })
})

test("only a Skeptic reviews, and only a recorded question", async () => {
  await expect(harness.review(input, [], { actor: ActorKind.Investigator })).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  const inferred = { ...input, candidate: { ...input.candidate, output: { resultIndex: 0, outputIndex: 0 } } }
  await expect(harness.review(inferred, [])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  await expect(harness.review({ ...input, commit: null }, [])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  const nothing = {} as any
  const context = simulatedExecution({ taskId: "review", ...as(ActorKind.Skeptic), trace: harness.trace })
  await expect(createCandidateReviewer({ read: nothing, gateway: nothing }).review(inferred, context)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
})

test("optional capabilities may be missing or fail without ending the check", async () => {
  const failing = { name: "atlas.related", description: "Related", input_schema: { type: "object" }, invoke: async () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "Down")) }
  const steps = () => [plan(), calling(["atlas_related", { seeds: ["S1"], input: {} }]), says("stands")]
  const run = await harness.review(input, steps(), { capabilities: [failing] })
  expect(run.result.disposition.decision).toBe("approve")
  expect(outcomeOf(run).output.limitations).toContain("atlas.related could not answer (unavailable).")
  const unlisted = await harness.review(input, [plan(), says("stands")], { read: read => ({ ...read, listCapabilities: async () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "Down")) }) })
  expect(unlisted.result.disposition.decision).toBe("approve")
})
