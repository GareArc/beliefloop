import { expect, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  evidenceOf,
  findSeedGaps,
  findSkepticProblem,
  JudgmentRecord,
  MutationStatus,
  MutationType,
  OperationErrorCode,
  ReadStatus,
  type RecordedJudgment,
  ReviewDelivery,
  SeedStatus,
  TraceEventName,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution, traceReads } from "../doubles/execution"
import { RecordingReviewDesk } from "../doubles/interaction"
import { authorization, batch, draft, LABEL, prepared } from "./examples"

const RESTRICTED_LABEL = "other-team"
const BOTH = [LABEL, RESTRICTED_LABEL]
const INSIDER = authorization(ActorKind.Investigator, { accessLabels: BOTH })
const OUTSIDER = authorization(ActorKind.Investigator)
const QUESTIONS = ["Is the first default intended?", "Is the second default intended?"]

// Five Beliefs that one search returns together: two targets, one premise for each, and a distractor.
// The second premise is the only one that the outsider cannot read.
async function arrange() {
  const core = new SimulatedCore()
  const names = ["first", "second", "first premise", "second premise", "distractor"]
  const labels = names.map(name => (name === "second premise" ? RESTRICTED_LABEL : LABEL))
  const provider = authorization(ActorKind.Provider, { accessLabels: BOTH })
  const admitted = await core.commit(
    batch({
      sources: names.map((name, index) => prepared(`S-${index}`, name, { access_labels: [labels[index]!] })),
      mutations: names.map((name, index) => ({
        type: MutationType.Create,
        draft: draft({
          subject: `Default of the ${name}`,
          basis: { source_refs: [{ source_id: `S-${index}` }], premise_refs: [], reason: "Read" },
        }),
      })),
    }),
    provider,
  )
  if (admitted.status !== MutationStatus.Committed) throw new Error(admitted.status)
  const [first, second, ...others] = admitted.commit.changes.map(change => change.after)
  const targets = [first!, second!]
  const [firstPremise, secondPremise, distractor] = others
  const premises = [firstPremise!, secondPremise!]

  const trace = new SimulatedTrace()
  const context = simulatedExecution({ taskId: "ask-1", authorization: INSIDER, trace })
  const search = traceReads(new SimulatedRead(core), context.trace).search
  const found = await search({ text: "default" }, { ...context, minWatermark: 1 })
  if (found.result.status !== ReadStatus.Ok) throw new Error(found.result.status)
  expect(found.result.value.hits).toHaveLength(names.length)

  const recorded: RecordedJudgment = {
    unit: { seeds: targets, minWatermark: 1 },
    judgment: {
      operationId: "ask-1",
      mutations: [],
      reviews: targets.map((ref, index) => ({
        target: { ref },
        question: QUESTIONS[index]!,
        reason: "The reason is not recorded",
        delivery: ReviewDelivery.Board,
      })),
      outputs: premises.map((premise, reviewIndex) => ({
        reviewIndex,
        reads: [found.trace],
        reason: `Compared with premise ${reviewIndex}`,
        adopted: { source_refs: [], premise_refs: [premise] },
      })),
    },
    seeds: targets.map((seed, index) => ({
      seed,
      status: SeedStatus.Covered,
      mutationIndexes: [],
      reviewIndexes: [index],
      reason: "It needs an answer",
    })),
    unknowns: [],
  }
  const judgment = await context.trace.record({ name: TraceEventName.JudgmentRecorded, data: recorded })
  const desk = new RecordingReviewDesk(core)
  const publication = { judgment, record: recorded.judgment, commit: null }
  return { core, trace, desk, publication, targets, premises, distractor: distractor!, read: found.trace }
}

test("two questions from one search each resolve to their own evidence", async () => {
  const { trace, desk, publication, targets, premises, distractor, read } = await arrange()
  const reviews = await desk.publish(publication, INSIDER)
  expect(reviews.map(({ target }) => target)).toEqual(targets)

  for (const [index, { operationId, reviewIndex }] of reviews.entries()) {
    const found = await trace.findJudgment(operationId, INSIDER)
    if (found.status !== ReadStatus.Ok) throw new Error(found.status)
    const evidence = evidenceOf(found.value.recorded.judgment, reviewIndex)
    expect(evidence).toMatchObject({ premise_refs: [premises[index]], source_refs: [], reads: [read] })
    expect(evidence.premise_refs).not.toContainEqual(distractor)
  }
  expect(() => evidenceOf(publication.record, 2)).toThrow("no review 2")
})

test("a question about a mutation resolves to the evidence of that mutation", () => {
  const source = { source_id: "S-1" }
  const premise: BeliefRef = { belief_id: "B-1", revision: 1 }
  const retired: BeliefRef = { belief_id: "B-2", revision: 3 }
  const ask = (mutationIndex: number) => ({ target: { mutationIndex }, question: "Why?", reason: "Unclear", delivery: "board" })
  const basis = { source_refs: [source], premise_refs: [premise], reason: "Read" }
  const bind = (mutationIndex: number) => ({ mutationIndex, reads: [], reason: `Reason ${mutationIndex}` })
  const retire = { type: "retire", target: retired, reason: "Superseded" }
  const record = JudgmentRecord.parse({
    operationId: "op-1",
    mutations: [retire, { type: "create", draft: draft({ kind: "inferred", basis }) }],
    reviews: [ask(1), ask(0)],
    outputs: [{ ...bind(0), adopted: { source_refs: [source], premise_refs: [] } }, bind(1)],
  })
  expect([0, 1].map(index => evidenceOf(record, index))).toEqual([
    { source_refs: [source], premise_refs: [premise], reads: [], reason: "Reason 1" },
    { source_refs: [source], premise_refs: [], reads: [], reason: "Reason 0" },
  ])
})

test("a readable target does not open a question that rests on restricted evidence", async () => {
  const { core, desk, publication, targets } = await arrange()
  const [open, restricted] = await desk.publish(publication, INSIDER)
  expect((await core.get(targets[1]!, OUTSIDER)).status).toBe(ReadStatus.Ok)

  expect(await desk.get(open!.id, OUTSIDER)).toEqual({ status: ReadStatus.Ok, value: open! })
  expect(await desk.get(restricted!.id, OUTSIDER)).toEqual({ status: ReadStatus.Forbidden })
  expect(await desk.findByOperation("ask-1", OUTSIDER)).toEqual([
    { status: ReadStatus.Ok, value: open! },
    { status: ReadStatus.Forbidden },
  ])
})

test("a Review carries the labels of its target, its premises and its Sources", async () => {
  const { desk, publication, targets, premises } = await arrange()
  const open = { source_refs: [], premise_refs: [targets[0]!] }
  const restrictedSource = { source_refs: [{ source_id: "S-3" }], premise_refs: [] }
  const cases = [
    { target: targets[0]!, adopted: open, labels: [LABEL] },
    { target: premises[1]!, adopted: open, labels: BOTH },
    { target: targets[0]!, adopted: { source_refs: [], premise_refs: [premises[1]!] }, labels: BOTH },
    { target: targets[0]!, adopted: restrictedSource, labels: BOTH },
  ]
  const record = {
    ...publication.record,
    reviews: cases.map(({ target: ref }) => ({ ...publication.record.reviews[0]!, target: { ref } })),
    outputs: cases.map(({ adopted }, reviewIndex) => ({ reviewIndex, reads: [], reason: "Read", adopted })),
  }
  const reviews = await desk.publish({ ...publication, record }, INSIDER)
  expect(reviews.map(({ accessLabels }) => accessLabels)).toEqual(cases.map(({ labels }) => labels))
})

test("publishing without access to all evidence opens nothing", async () => {
  const { desk, publication } = await arrange()
  await expect(desk.publish(publication, OUTSIDER)).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  expect(await desk.findByOperation("ask-1", INSIDER)).toEqual([])
})

test("a replay returns the same Reviews to their reader and nothing to anyone else", async () => {
  const { core, desk, publication, targets, premises } = await arrange()
  const original = await desk.publish(publication, INSIDER)
  const dream = authorization(ActorKind.Dream, { accessLabels: BOTH })
  const moved = await core.commit(
    batch({
      operation_id: "dream-1",
      actor: dream.actor,
      sources: undefined,
      mutations: [...targets, ...premises].map(target => ({ type: MutationType.Retire, target, reason: "Superseded" })),
    }),
    dream,
  )
  expect(moved.status).toBe(MutationStatus.Committed)
  expect(await desk.publish(publication, INSIDER)).toEqual(original)
  const { reviews, outputs } = publication.record
  const extended = {
    ...publication.record,
    reviews: [...reviews, reviews[0]!],
    outputs: [...outputs, { ...outputs[0]!, reviewIndex: 2 }],
  }
  expect(await desk.publish({ ...publication, record: extended }, INSIDER)).toEqual(original)

  // The outsider may read everything that this altered record cites, but not the Review stored under its key.
  const altered = outputs.map((output, index) => ({ ...output, adopted: { source_refs: [], premise_refs: [targets[index]!] } }))
  const replay = { ...publication, record: { ...publication.record, outputs: altered } }
  const refusal = await desk.publish(replay, OUTSIDER).catch(error => error)
  expect(refusal).toMatchObject({ code: OperationErrorCode.Forbidden })
  for (const question of QUESTIONS) expect(refusal.message).not.toContain(question)
})

test("a recorded judgment is recovered only with the labels of the run that made it", async () => {
  const { trace } = await arrange()
  const elsewhere = { ...INSIDER, workspaceId: "other" }
  expect(await trace.findJudgment("ask-1", OUTSIDER)).toEqual({ status: ReadStatus.Forbidden })
  expect(await trace.findJudgment("ask-1", elsewhere)).toEqual({ status: ReadStatus.NotFound })
  expect((await trace.findJudgment("ask-1", INSIDER)).status).toBe(ReadStatus.Ok)

  // Starting a run under the same ID must not change who may read what an earlier run recorded.
  for (const authorization of [OUTSIDER, elsewhere]) simulatedExecution({ taskId: "ask-1", authorization, trace })
  expect(await trace.findJudgment("ask-1", OUTSIDER)).toEqual({ status: ReadStatus.Forbidden })
  expect((await trace.findJudgment("ask-1", INSIDER)).status).toBe(ReadStatus.Ok)
})

test("names the seeds that a model left out, repeated or made up", () => {
  const seed = (id: number, revision = 1): BeliefRef => ({ belief_id: `B-${id}`, revision })
  const requested = [seed(1), seed(2), seed(3)]
  expect(findSeedGaps(requested, [seed(3), seed(1), seed(2)])).toEqual({ missing: [], unexpected: [], repeated: [] })
  expect(findSeedGaps(requested, [seed(1), seed(1), seed(2, 2), seed(4)])).toEqual({
    missing: [seed(2), seed(3)],
    unexpected: [seed(2, 2), seed(4)],
    repeated: [seed(1)],
  })
})

const PREMISES = [1, 2].map(id => ({ belief_id: `B-${id}`, revision: 1 }))
const INFERENCE = { belief_id: "B-3", revision: 1 }
const READ = new Map<string, BeliefKind>([
  [beliefKey(PREMISES[0]!), BeliefKind.Observed],
  [beliefKey(PREMISES[1]!), BeliefKind.Asserted],
  [beliefKey({ ...PREMISES[0]!, revision: 2 }), BeliefKind.Observed],
  [beliefKey(INFERENCE), BeliefKind.Inferred],
])
const tension = (premise_refs: BeliefRef[], overrides = {}) => ({
  type: "create",
  draft: draft({ kind: "inferred", state: "open", basis: { source_refs: [], premise_refs, reason: "They differ" }, ...overrides }),
})
const question = (target: object, delivery = "board") => ({ target, question: "Which holds?", reason: "They differ", delivery })
const bound = (target: object) => ({ ...target, reads: [], reason: "Both were read" })
const asking = (mutation: object, delivery?: string) => ({
  mutations: [mutation],
  reviews: [question({ mutationIndex: 0 }, delivery)],
  outputs: [bound({ mutationIndex: 0 })],
})
const aboutExisting = (premise_refs: BeliefRef[]) => ({
  mutations: [],
  reviews: [question({ ref: INFERENCE })],
  outputs: [{ ...bound({ reviewIndex: 0 }), adopted: { source_refs: [], premise_refs } }],
})

test.each<[string, object, string | null]>([
  ["abstains", { mutations: [], reviews: [], outputs: [] }, null],
  ["asks about a new open inference", asking(tension(PREMISES)), null],
  ["asks about an existing Belief", aboutExisting(PREMISES), null],
  ["creates without asking", { ...asking(tension(PREMISES)), reviews: [] }, "must ask a question"],
  ["notifies a person", asking(tension(PREMISES), "notify"), "only on the board"],
  ["creates a held inference", asking(tension(PREMISES, { state: "held" })), "only open Inferred"],
  [
    "creates an observation",
    asking({ type: "create", draft: draft({ state: "open", basis: { ...draft().basis, premise_refs: PREMISES } }) }),
    "only open Inferred",
  ],
  ["revises", asking({ ...tension(PREMISES), type: "revise", target: INFERENCE }), "cannot revise"],
  [
    "retires",
    {
      ...asking({ type: "retire", target: INFERENCE, reason: "Old" }),
      outputs: [{ ...bound({ mutationIndex: 0 }), adopted: { source_refs: [], premise_refs: PREMISES } }],
    },
    "cannot retire",
  ],
  ["cites one premise", asking(tension(PREMISES.slice(0, 1))), "two distinct"],
  ["cites two revisions of one Belief", asking(tension([PREMISES[0]!, { ...PREMISES[0]!, revision: 2 }])), "two distinct"],
  ["cites an inference as a premise", asking(tension([PREMISES[0]!, INFERENCE])), "two distinct"],
  ["cites a premise it never read", asking(tension([PREMISES[0]!, { belief_id: "B-9", revision: 1 }])), "two distinct"],
  ["asks about an existing Belief on one premise", aboutExisting(PREMISES.slice(0, 1)), "two distinct"],
])("a Skeptic that %s", (_, judgment, problem) => {
  const found = findSkepticProblem(JudgmentRecord.parse({ operationId: "op-1", ...judgment }), READ)
  if (problem === null) expect(found).toBeNull()
  else expect(found).toContain(problem)
})
