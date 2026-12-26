import { beforeEach, describe, expect, test } from "bun:test"
import {
  ActorKind,
  AdmissionStatus,
  type BeliefDraft,
  type BeliefRef,
  type Candidate,
  type DiscussionTurn,
  type Disposition,
  HumanSignal,
  Judgment,
  JudgmentRecord,
  OperationErrorCode,
  ReadStatus,
  Resolution,
  ResolutionIntake,
  resolutionSignal,
  Ticket,
  ticketContent,
  TraceEventName,
  type TraceRef,
} from "../../contracts"
import { createFindings, type Findings, INTAKES, RESOLUTION } from "./findings"
import { draft } from "./examples"

let findings: Findings
let judged: Awaited<ReturnType<Findings["judged"]>>
beforeEach(async () => {
  findings = await createFindings()
  judged = await findings.judged()
})

const candidate = (outputIndex: number): Candidate => ({ operationId: "investigate-1", output: { resultIndex: 0, outputIndex } })
const DIFFERENCE = candidate(1)
const basisOn = (...premise_refs: BeliefRef[]) => ({ source_refs: [], premise_refs, reason: "Read again" })
const deciding = (decision: "approve" | "suppress", of: Candidate, ...premises: BeliefRef[]) => (reads: TraceRef[]): Disposition => ({
  decision,
  candidate: of,
  basis: basisOn(...premises),
  reads,
})
const approved = () => {
  const { gateway, limit } = findings.admitted
  return findings.review("review-1", { beliefs: [gateway, limit], search: "request limit" }, deciding("approve", DIFFERENCE, gateway, limit))
}
const roundTrip = <T>(schema: { parse(value: unknown): T }, value: T) => expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value)
const invalidInput = (message: string) => ({ code: OperationErrorCode.InvalidInput, message: expect.stringContaining(message) })

describe("a judgment", () => {
  test("holds independent results: two classes under one Seed, an assessment, no finding and an incomplete check", () => {
    const { record } = judged.recorded
    roundTrip(JudgmentRecord, record)
    const [mixed, aligned, nothing, incomplete] = record.results
    expect(mixed!.outputs.map(output => (output.type === "review" ? output.classification : output.type))).toEqual(["inferred", "difference", "open_question"])
    expect(mixed).not.toHaveProperty("assessment")
    expect(aligned).toMatchObject({ status: "covered", outputs: [], assessment: "aligned" })
    expect(nothing).toEqual({ seed: findings.admitted.banner, status: "covered", outputs: [] })
    expect(incomplete).toMatchObject({ status: "unresolved", outputs: [] })
  })

  test.each<[string, (admitted: Findings["admitted"]) => { seed: BeliefRef; premises: BeliefRef[]; open?: BeliefRef[] }, string]>([
    ["rests on the Seed alone", ({ exports }) => ({ seed: exports, premises: [exports] }), "asserted rule"],
    ["rests on the Seed alone, itself a rule", ({ limit }) => ({ seed: limit, premises: [limit] }), "asserted rule"],
    ["adopts the rule but not the Seed", ({ exports, retention }) => ({ seed: exports, premises: [retention] }), "that exact seed"],
    ["adopts only records other than the Seed", ({ exports, banner, retention }) => ({ seed: exports, premises: [banner, retention] }), "that exact seed"],
    ["adopts a Seed that was not read", ({ exports, retention }) => ({ seed: exports, premises: [exports, retention], open: [retention] }), "which none of its reads opened"],
    ["adopts no rule", ({ exports, banner }) => ({ seed: exports, premises: [exports, banner] }), "asserted rule"],
    ["adopts a rule that was only found", ({ exports, retention }) => ({ seed: exports, premises: [retention], open: [exports] }), "which none of its reads opened"],
  ])("cannot assess a Seed as aligned if it %s", async (_, of, problem) => {
    const { seed, premises, open = premises } = of(findings.admitted)
    const { context, reads } = findings.run(ActorKind.Investigator, "investigate-2")
    const traces = await Promise.all(open.map(async ref => (await reads.get(ref)).trace))
    const results = [{ seed, status: "covered" as const, assessment: "aligned" as const, outputs: [], basis: basisOn(...premises), reads: traces }]
    await expect(context.trace.recordJudgment({ seeds: [seed], minWatermark: 0 }, { results })).rejects.toMatchObject(invalidInput(problem))
    expect(await findings.trace.findJudgment("investigate-2")).toEqual({ status: ReadStatus.NotFound })
  })

  test("can assess a Seed as aligned if it adopts the Seed and a current rule, each with its read", async () => {
    const { exports, retention } = findings.admitted
    const { context, reads } = findings.run(ActorKind.Investigator, "investigate-2")
    const traces = await Promise.all([exports, retention].map(async ref => (await reads.get(ref)).trace))
    const result = { seed: exports, status: "covered" as const, assessment: "aligned" as const, outputs: [], basis: basisOn(exports, retention), reads: traces }
    expect((await context.trace.recordJudgment({ seeds: [exports], minWatermark: 0 }, { results: [result] })).record.results).toEqual([result])
  })

  test("cannot assess a Seed as aligned with another revision of that Seed in its place", async () => {
    const { limit, retention } = findings.admitted
    const { retired } = await findings.updateGuidance()
    const { context, reads } = findings.run(ActorKind.Investigator, "investigate-2")
    const traces = await Promise.all([limit, retention].map(async ref => (await reads.get(ref)).trace))
    const results = [{ seed: retired, status: "covered" as const, assessment: "aligned" as const, outputs: [], basis: basisOn(limit, retention), reads: traces }]
    await expect(context.trace.recordJudgment({ seeds: [retired], minWatermark: 0 }, { results })).rejects.toMatchObject(invalidInput("that exact seed"))
  })

  // No assessment claims no comparison, so any opened evidence will do, and none is needed.
  test("needs neither the Seed nor a rule for an ordinary covered result", async () => {
    const { exports, banner, retention } = findings.admitted
    for (const [index, premises] of [[retention], [banner], [exports], []].entries()) {
      const { context, reads } = findings.run(ActorKind.Investigator, `investigate-covered-${index}`)
      const traces = await Promise.all(premises.map(async ref => (await reads.get(ref)).trace))
      const result = { seed: exports, status: "covered" as const, outputs: [], ...(premises.length > 0 && { basis: basisOn(...premises), reads: traces }) }
      expect((await context.trace.recordJudgment({ seeds: [exports], minWatermark: 0 }, { results: [result] })).record.results).toEqual([result])
    }
  })

  test.each(["the rule as it was before its retirement", "its retired revision"])("cannot assess a Seed as aligned with %s", async which => {
    const { gateway, limit } = findings.admitted
    const { retired } = await findings.updateGuidance()
    const rule = which === "its retired revision" ? retired : limit
    const { context, reads } = findings.run(ActorKind.Investigator, "investigate-2")
    const traces = await Promise.all([gateway, rule].map(async ref => (await reads.get(ref)).trace))
    const result = { seed: gateway, status: "covered" as const, outputs: [], basis: basisOn(gateway, rule), reads: traces }
    const record = (extra: { assessment?: "aligned" }) =>
      context.trace.recordJudgment({ seeds: [gateway], minWatermark: 0 }, { results: [{ ...result, ...extra }] })
    await expect(record({ assessment: "aligned" })).rejects.toMatchObject(invalidInput("another, current asserted rule"))
    // Without the assessment it may still be cited.
    expect((await record({})).record.results).toHaveLength(1)
  })

  test("is refused when it is recorded if one of its questions has no classification", async () => {
    const { limit } = findings.admitted
    const { context, reads } = findings.run(ActorKind.Investigator, "investigate-2")
    const { trace } = await reads.get(limit)
    const intent = { target: { ref: limit }, question: "Why?", reason: "Unknown", delivery: "board" as const }
    const results = [{ seed: limit, status: "covered" as const, outputs: [{ type: "review" as const, intent, basis: basisOn(limit), reads: [trace] }] }]
    const recorded = context.trace.recordJudgment({ seeds: [limit], minWatermark: 0 }, { results })
    await expect(recorded).rejects.toMatchObject(invalidInput("needs a classification"))
    expect(await findings.trace.findJudgment("investigate-2")).toEqual({ status: ReadStatus.NotFound })
  })

  test("cannot be aligned without evidence, beside an output or while unresolved", () => {
    const [mixed, aligned, nothing, incomplete] = judged.recorded.record.results
    const { basis: _, reads: __, ...bare } = aligned as Extract<typeof aligned, { status: "covered" }>
    for (const result of [bare, { ...nothing, assessment: "aligned" }, { ...aligned, outputs: mixed!.outputs }, { ...incomplete, assessment: "aligned" }]) {
      expect(Judgment.safeParse({ results: [result] }).success).toBe(false)
    }
  })

  test("cannot claim a difference with one side only", async () => {
    const { limit } = findings.admitted
    const { context, reads } = findings.run(ActorKind.Investigator, "investigate-2")
    const { trace } = await reads.get(limit)
    const asking = (classification: "difference" | "open_question") => ({
      type: "review" as const,
      classification,
      intent: { target: { ref: limit }, question: "Why?", reason: "Unknown", delivery: "board" as const },
      basis: basisOn(limit),
      reads: [trace],
    })
    const record = (classification: "difference" | "open_question") =>
      context.trace.recordJudgment({ seeds: [limit], minWatermark: 0 }, { results: [{ seed: limit, status: "covered", outputs: [asking(classification)] }] })
    await expect(record("difference")).rejects.toMatchObject(invalidInput("each side"))
    expect((await record("open_question")).record.results).toHaveLength(1)
  })
})

describe("a disposition", () => {
  test("is recorded in the run of the reviewer and leaves the judgment as it was", async () => {
    const { trace, disposition } = await approved()
    expect(trace.runId).toContain("review-1")
    expect(findings.trace.events.at(-1)).toMatchObject({ name: TraceEventName.DispositionRecorded, data: disposition })
    expect(await findings.trace.findJudgment("investigate-1")).toEqual({ status: ReadStatus.Ok, value: judged.recorded })
    // A review decides about a candidate and proposes none.
    expect(await findings.trace.findJudgment("review-1")).toEqual({ status: ReadStatus.NotFound })
  })

  test("suppresses a candidate that newer evidence answers, although both of its premises still hold", async () => {
    const { raised } = await findings.updateGuidance()
    const { disposition } = await findings.review("review-1", { beliefs: [raised], search: "request limit" }, deciding("suppress", DIFFERENCE, raised))
    expect(() => findings.publish(judged, { trace: { runId: "r", sequence: 0 }, disposition })).toThrow("not approved")
  })

  // Publication has to do this check, and does not exist yet. The approval alone cannot show it.
  test("stays an approval when a premise is retired after it, so the publisher has to look again", async () => {
    const ticket = findings.publish(judged, await approved())
    expect(await findings.outdatedPremises(ticket)).toEqual([])
    await findings.updateGuidance()
    expect(await findings.outdatedPremises(ticket)).toEqual([findings.admitted.limit])
  })

  test("asks for another check while no index can answer, and then nothing is published", async () => {
    findings.index.unavailable = true
    const { gateway, limit } = findings.admitted
    const open = { beliefs: [gateway, limit], search: "request limit" }
    await expect(findings.review("review-1", open, deciding("approve", DIFFERENCE, gateway, limit))).rejects.toMatchObject(invalidInput("without a search"))
    const again = await findings.review("review-2", open, reads => ({ decision: "recheck", candidate: DIFFERENCE, reason: "No index answered", reads }))
    expect(() => findings.publish(judged, again)).toThrow("not approved")
  })

  test.each<[string, (admitted: Findings["admitted"]) => [open: BeliefRef[], search: string | undefined, decide: (reads: TraceRef[]) => Disposition], string]>([
    ["approves without a search", ({ gateway, limit }) => [[gateway, limit], undefined, deciding("approve", DIFFERENCE, gateway)], "without a search"],
    ["approves without opening all evidence again", ({ gateway }) => [[gateway], "limit", deciding("approve", DIFFERENCE, gateway)], "all evidence of the candidate"],
    ["calls an approved question a repetition", ({ gateway, limit }) => [[gateway, limit], "limit", reads => ({ ...deciding("approve", DIFFERENCE, gateway)(reads), repeats: "T-1" }) as Disposition], "approves a repetition"],
    ["cites what it did not open", ({ gateway, limit }) => [[gateway], "limit", deciding("suppress", DIFFERENCE, limit)], "none of its reads"],
    ["is about an inference", ({ gateway, limit }) => [[gateway, limit], "limit", deciding("approve", candidate(0), gateway)], "no recorded question"],
    ["is about an unknown operation", ({ gateway, limit }) => [[gateway, limit], "limit", deciding("approve", { ...DIFFERENCE, operationId: "op-404" }, gateway)], "no recorded question"],
    ["names a read of another run", ({ gateway }) => [[gateway], "limit", reads => deciding("suppress", DIFFERENCE, gateway)([...reads, judged.recorded.trace])], "did not make"],
  ])("is refused if it %s", async (_, of, problem) => {
    const [beliefs, search, decide] = of(findings.admitted)
    await expect(findings.review("review-1", { beliefs, search }, decide)).rejects.toMatchObject(invalidInput(problem))
    expect(findings.trace.events.some(({ name }) => name === TraceEventName.DispositionRecorded)).toBe(false)
  })

  test("is refused from any other role, the proposer included", async () => {
    const { gateway, limit } = findings.admitted
    const { context, reads } = findings.run(ActorKind.Investigator, "review-1")
    const traces = [(await reads.search({ text: "limit" })).trace, (await reads.get(gateway)).trace, (await reads.get(limit)).trace]
    const data = deciding("approve", DIFFERENCE, gateway)(traces)
    await expect(context.trace.record({ name: TraceEventName.DispositionRecorded, data })).rejects.toMatchObject(invalidInput("cannot review"))
  })
})

describe("a Ticket", () => {
  test("copies what the judgment and its commit fixed, and names proposer and approval apart", async () => {
    const approval = await approved()
    const ticket = findings.publish(judged, approval)
    roundTrip(Ticket, ticket)
    const { gateway, limit } = findings.admitted
    expect(ticket).toMatchObject({
      candidate: DIFFERENCE,
      proposer: { kind: ActorKind.Investigator },
      target: judged.commit.changes[0]!.after,
      classification: "difference",
      delivery: "notify",
      basis: { premise_refs: [gateway, limit] },
      approval: approval.trace,
      tags: ["tag-request-limits"],
    })
    expect(ticket.reads).toHaveLength(2)
    // A retry of the publication writes the same content.
    expect(findings.publish(judged, approval)).toEqual(ticket)
  })

  test("keeps its evidence when a premise is retired later", async () => {
    const ticket = findings.publish(judged, await approved())
    const before = structuredClone(ticket)
    const { retired, raised } = await findings.updateGuidance()
    expect(ticket).toEqual(before)
    const premise = await findings.core.get(ticket.basis.premise_refs[1]!)
    expect(premise).toMatchObject({ value: { belief: { state: "active", claim: "Clients may send 100 requests per minute" }, head: retired } })
    expect(await findings.core.get(retired)).toMatchObject({ value: { belief: { state: "retired", replaced_by: raised } } })
  })

  test("needs a classification, the right operation, and the commit that its question is about", async () => {
    const approval = await approved()
    const { record } = judged.recorded
    const proposer = judged.commit.actor
    const unclassified = structuredClone(record)
    const question = unclassified.results[0]!.outputs[1]!
    if (question.type === "review") delete question.classification
    expect(() => ticketContent({ record: unclassified, commit: judged.commit, proposer, approval })).toThrow("no classification")
    expect(() => ticketContent({ record: { ...record, operationId: "op-2" }, commit: null, proposer, approval })).toThrow("another operation")
    expect(() => ticketContent({ record, commit: { ...judged.commit, operation_id: "op-2" }, proposer, approval })).toThrow("another operation")
    expect(() => ticketContent({ record, commit: null, proposer, approval })).toThrow("not committed")
  })

  test.each([[[]], [["tag-request-limits", "tag-gateway", "tag-documentation"]]])("keeps the Tag IDs %j and their order in a round trip", async tags => {
    const ticket: Ticket = { ...findings.publish(judged, await approved()), tags }
    roundTrip(Ticket, ticket)
    expect(Ticket.parse(ticket).tags).toEqual(tags)
  })

  test("cannot be proposed by a person or repeat a Tag", async () => {
    const ticket = findings.publish(judged, await approved())
    expect(Ticket.safeParse({ ...ticket, proposer: { kind: "human", id: "ana" } }).success).toBe(false)
    expect(Ticket.safeParse({ ...ticket, tags: ["a", "a"] }).success).toBe(false)
    expect(Ticket.safeParse({ ...ticket, tags: ["a", "b", "a"] }).success).toBe(false)
  })
})

describe("a resolution", () => {
  const extract = (signal: HumanSignal, source: { source_id: string }): BeliefDraft[] => [
    draft({ kind: "asserted", claim: signal.turns.at(-1)!.text, basis: { source_refs: [source], premise_refs: [], reason: "Confirmed" } }),
  ]
  let ticket: Ticket
  beforeEach(async () => {
    ticket = findings.publish(judged, await approved())
  })

  test("preserves the whole discussion: order, speakers, times, mentions and exact citations", async () => {
    roundTrip(Resolution, RESOLUTION)
    const { discussion } = Resolution.parse(JSON.parse(JSON.stringify(RESOLUTION)))
    expect(discussion.map(({ speaker, createdAt }) => [speaker.id, createdAt])).toEqual([
      ["ben", "2026-02-02T11:05:00.000Z"],
      ["chloe", "2026-02-02T11:20:30.250Z"],
      ["ben", "2026-02-03T08:58:00.000Z"],
    ])
    expect(discussion.map(({ mentions = [] }) => mentions.map(({ id }) => id))).toEqual([["ana", "chloe"], [], []])
    const { gateway, limit } = findings.admitted
    expect(discussion[1]!.references).toEqual([gateway, limit])
    // The citation stays exact when the Belief is retired later.
    const { retired } = await findings.updateGuidance()
    expect(await findings.core.get(discussion[1]!.references![1]!)).toMatchObject({ value: { belief: { revision: 1, state: "active" }, head: retired } })
  })

  test("hands on speakers, texts and citations, and leaves times and mentions in the snapshot", () => {
    const before = structuredClone(RESOLUTION)
    const { turns } = resolutionSignal(ticket, RESOLUTION)
    expect(turns.slice(1, -1)).toEqual(RESOLUTION.discussion.map(({ createdAt: _, mentions: __, ...turn }) => turn))
    expect(turns[2]!.references).toEqual([findings.admitted.gateway, findings.admitted.limit])
    expect(RESOLUTION).toEqual(before)
  })

  test("becomes one submission: the question, every turn in order and the conclusion as the final turn", () => {
    const signal = resolutionSignal(ticket, RESOLUTION)
    roundTrip(HumanSignal, signal)
    expect(signal).toMatchObject({ author: RESOLUTION.resolver, reviewId: ticket.id, target: ticket.target })
    expect(signal.turns.map(({ speaker, text }) => [speaker.id, text])).toEqual([
      ["investigator-1", ticket.question],
      ["ben", RESOLUTION.discussion[0]!.text],
      ["chloe", RESOLUTION.discussion[1]!.text],
      ["ben", RESOLUTION.discussion[2]!.text],
      ["ana", RESOLUTION.conclusion],
    ])
    expect(resolutionSignal(ticket, { ...RESOLUTION, discussion: [] }).turns).toHaveLength(2)
    expect(() => resolutionSignal(ticket, { ...RESOLUTION, ticketId: "T-2" })).toThrow("another Ticket")
  })

  test("is admitted once, and a second resolution of the Ticket cannot be admitted beside it", async () => {
    const intake = await findings.resolve(ticket, RESOLUTION, extract)
    roundTrip(ResolutionIntake, intake)
    expect(intake.admission).toMatchObject({ status: AdmissionStatus.Admitted, commit: { causes: ["investigate-1"] } })
    expect(await findings.resolve(ticket, RESOLUTION, extract)).toEqual(intake)
    const other = await findings.resolve(ticket, { ...RESOLUTION, conclusion: "Everybody keeps 100." }, extract)
    expect(other.admission).toMatchObject({ status: AdmissionStatus.Rejected, rejection: { status: "idempotency_mismatch" } })
  })

  test("stands apart from how far its processing got", async () => {
    expect((await findings.resolve(ticket, RESOLUTION, () => [])).admission).toEqual({ status: AdmissionStatus.Empty })
    for (const intake of Object.values(INTAKES)) roundTrip(ResolutionIntake, intake)
  })

  test("needs a conclusion and a person, and has no state that could reopen it", () => {
    for (const changed of [{ conclusion: " " }, { resolver: { kind: "agent", id: "helper" } }, { reopened: true }]) {
      expect(Resolution.safeParse({ ...RESOLUTION, ...changed }).success).toBe(false)
    }
  })

  const [first, second, third] = RESOLUTION.discussion as [DiscussionTurn, DiscussionTurn, DiscussionTurn]
  test.each<[string, unknown[], boolean]>([
    ["no discussion", [], true],
    ["a turn at the very time of the resolution", [{ ...first, createdAt: RESOLUTION.resolvedAt }], true],
    ["an agent among the speakers", [{ ...first, speaker: { kind: "agent", id: "helper" } }], true],
    ["turns out of order", [second, first, third], false],
    ["a turn after the resolution", [first, { ...third, createdAt: "2026-02-03T09:00:00.001Z" }], false],
    ["a turn without a time", [{ speaker: first.speaker, text: first.text }], false],
    ["a mention that is only a name", [{ ...first, mentions: ["ana"] }], false],
    ["a mention of a role", [{ ...first, mentions: [{ kind: "skeptic", id: "skeptic" }] }], false],
    ["a citation without a revision", [{ ...first, references: [{ belief_id: "simulated-B-3" }] }], false],
  ])("is checked with %s", (_, discussion, accepted) => {
    expect(Resolution.safeParse({ ...RESOLUTION, discussion }).success).toBe(accepted)
  })
})
