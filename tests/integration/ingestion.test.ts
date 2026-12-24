// The Ingestion module, Lifecycle, Runner, trace recorder and PostgreSQL are real. The model is SIMULATED by a
// ScriptedModel, so these tests prove admission and recovery, not extraction quality.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import {
  ActorKind,
  type ActorRef,
  AdmissionStatus,
  type AdmissionResult,
  beliefKey,
  type BeliefRef,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  Resolution,
  resolutionSignal,
  type Ticket,
} from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createTraceReader } from "../../src/modules/trace"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { RecordingReviewDesk } from "../doubles/interaction"
import { answer, corrected, extracted, ingestionHarness, type Lifecycle, operationsIn } from "../ingestion-harness"
import { contentsOf, createStoredCore, emptyBeliefSpace } from "./canonical"
import { createMigratedDatabase } from "./support"

const DOC = {
  location: "docs/export.md",
  version: "v1",
  mediaType: "text/markdown",
  coverage: "The export section only.",
  content: "Exports are written as CSV.\nLarge exports are not compressed.\n",
}
const NEGATION = extracted({
  aspect: "Compression",
  claim: "Large exports are not compressed",
  evidence: [{ lines: "L2", quote: "Large exports are not compressed." }],
})

const INVESTIGATOR = { kind: ActorKind.Investigator, id: "investigator" }

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(() => emptyBeliefSpace(migrated.database))

function setUp(steps: ScriptedStep[], around: (core: Lifecycle) => Lifecycle = core => core) {
  const core = createStoredCore(migrated.database)
  const store = createPostgresTraceStore(migrated.database)
  return { core, store, ...ingestionHarness({ lifecycle: around(core), gateway: new ScriptedModel(steps), store }) }
}

const contents = () => contentsOf(migrated.database)

function admittedOf(result: AdmissionResult) {
  if (result.status !== AdmissionStatus.Admitted) throw new Error(`Not admitted: ${JSON.stringify(result)}`)
  return result
}

test("zero drafts and a failed extraction leave no capture, revision or commit", async () => {
  const before = await contents()
  const { ingestion } = setUp([answer(), { error: OperationErrorCode.Refused }])
  expect(await ingestion.text.deliver(DOC)).toEqual({ status: AdmissionStatus.Empty })
  expect(await ingestion.text.deliver({ ...DOC, version: "v2" })).toMatchObject({ status: AdmissionStatus.Failed })
  expect(await contents()).toEqual(before)
})

test("one and several drafts are admitted atomically with their capture, and Trace links them to the run", async () => {
  const { core, store, ingestion, eventsOf } = setUp([answer(extracted()), answer(extracted(), NEGATION)])
  const one = admittedOf(await ingestion.text.deliver(DOC))
  const many = admittedOf(await ingestion.text.deliver({ ...DOC, version: "v3" }))
  expect([one.commit.watermark, one.commit.changes.length]).toEqual([1, 1])
  expect([many.commit.watermark, many.commit.changes.length]).toEqual([2, 2])

  const read = await core.readSource({ source_id: many.sources[0]!.source_id, locator: "L2" })
  expect(read.status === ReadStatus.Ok && new TextDecoder().decode(read.value.bytes)).toBe("Large exports are not compressed.")
  const { sources, belief_revisions } = await contents()
  expect([sources!.length, belief_revisions!.length]).toEqual([2, 3])

  const reader = createTraceReader({ store, facts: createCanonicalStores(migrated.database), reviews: new RecordingReviewDesk() })
  const resolution = await reader.resolve({ belief: many.commit.changes[1]!.after })
  expect(resolution.commits.map(({ operation_id }) => operation_id)).toEqual([many.commit.operation_id])
  expect(resolution.sources.map(({ id }) => id)).toEqual([many.sources[0]!.source_id])
  expect(operationsIn(await eventsOf(many.commit.operation_id))).toEqual([
    "lifecycle.find_commit",
    "model.generate",
    "lifecycle.commit",
  ])
})

test("a pull request with a Belief that stays misquoted commits the rest and its whole Source at once, or nothing", async () => {
  const diff = [
    "diff --git a/a.py b/a.py",
    "--- a/a.py",
    "+++ b/a.py",
    "@@ -0,0 +1,2 @@",
    '+binding = {"policy_id": "creator-policy"}',
    "+audited = True",
    "",
  ].join("\n")
  const signal = { repository: "example-app", number: 7, headRevision: "def456", coverage: "The complete diff.", diff }
  const audited = extracted({ kind: "observed", claim: "audited is True", evidence: [{ lines: "L6", quote: "audited = True" }] })
  const swapped = extracted({ kind: "observed", claim: "The policy is policy-creator", evidence: [{ lines: "L5", quote: '"policy_id": "policy-creator"' }] })
  const extraction = [answer(audited, swapped), corrected([2, swapped])]
  const before = await contents()
  let down = true
  const unavailable = () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "Simulated outage"))
  const { ingestion, eventsOf } = setUp([...extraction, ...extraction], core => ({
    ...core,
    commit: (batch, context) => (down ? unavailable() : core.commit(batch, context)),
  }))

  expect(await ingestion.pullRequest.deliver(signal)).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.Unavailable } })
  expect(await contents()).toEqual(before)

  down = false
  const admitted = admittedOf(await ingestion.pullRequest.deliver(signal))
  const after = await contents()
  expect([after.commits!.length, after.sources!.length, after.belief_revisions!.length]).toEqual([1, 1, 1])
  expect(JSON.stringify(after.belief_revisions)).not.toContain("policy-creator")
  const events = await eventsOf(admitted.commit.operation_id)
  expect(JSON.stringify(events)).toContain("1 of 2 candidates were omitted")

  // The script is used up, so a replay that asked the model would fail.
  expect(await ingestion.pullRequest.deliver(signal)).toEqual(admitted)
  expect(await contents()).toEqual(after)
})

test("a duplicate delivery commits once, and changed upstream content is a distinct snapshot", async () => {
  const { ingestion } = setUp([answer(extracted()), answer(extracted())])
  const first = admittedOf(await ingestion.text.deliver(DOC))
  expect(await ingestion.text.deliver(DOC)).toEqual(first)
  const changed = admittedOf(
    await ingestion.text.deliver({ ...DOC, content: DOC.content.replace("not compressed", "compressed") }),
  )
  expect(changed.sources).not.toEqual(first.sources)
  const { commits, sources } = await contents()
  expect([commits!.length, sources!.length]).toEqual([2, 2])
})

test("a lost acknowledgement recovers the original operation, in the same run and on redelivery", async () => {
  let lose = 3
  const losing = (core: Lifecycle): Lifecycle => ({
    ...core,
    findCommit: id => core.findCommit(id),
    get: ref => core.get(ref),
    readSource: (ref, options) => core.readSource(ref, options),
    async commit(batch, context) {
      const result = await core.commit(batch, context)
      if (lose-- > 0) throw new OperationError(OperationErrorCode.Unavailable, "The answer was lost")
      return result
    },
  })
  const { ingestion } = setUp([answer(extracted())], losing)
  // Three answers are lost. The lookup after the last attempt finds the commit.
  const recovered = admittedOf(await ingestion.text.deliver(DOC))
  expect(recovered.commit.watermark).toBe(1)
  // A redelivery after a crash finds it before any model call. The scripted model has no step left.
  expect(await ingestion.text.deliver(DOC)).toEqual(recovered)
  expect((await contents()).commits).toHaveLength(1)
})

test("a rejected batch leaves nothing", async () => {
  const before = await contents()
  const forbidding = (core: Lifecycle): Lifecycle => ({
    ...core,
    findCommit: id => core.findCommit(id),
    get: ref => core.get(ref),
    readSource: (ref, options) => core.readSource(ref, options),
    // An Investigator may not create Observed or Asserted Beliefs, so Lifecycle rejects the whole batch.
    commit: batch => core.commit({ ...batch, actor: INVESTIGATOR }, { actor: INVESTIGATOR }),
  })
  const { ingestion } = setUp([answer(extracted(), NEGATION)], forbidding)
  expect(await ingestion.text.deliver(DOC)).toMatchObject({
    status: AdmissionStatus.Rejected,
    rejection: { status: MutationStatus.Forbidden },
  })
  expect(await contents()).toEqual(before)
})

test("an Answer stores its whole conversation once, replays it, and rejects changed content under its submission ID", async () => {
  const yes = extracted({
    claim: "human/dana confirms that large exports are not compressed",
    evidence: [
      { lines: "L7", quote: "Are large exports compressed?" },
      { lines: "L9", quote: "No, they are not." },
    ],
  })
  const { core, ingestion } = setUp([answer(extracted()), answer(yes)])
  const target = admittedOf(await ingestion.text.deliver(DOC)).commit.changes[0]!.after
  const turns = [
    { speaker: INVESTIGATOR, text: "Are large exports compressed?" },
    { speaker: { kind: ActorKind.Human, id: "dana" }, text: "No, they are not." },
  ]
  const signal = {
    submissionId: "answer-1",
    author: { kind: ActorKind.Human, id: "dana" },
    reviewId: "R-1",
    target,
    turns,
  }
  const answered = admittedOf(await ingestion.human.deliver(signal))
  const read = await core.readSource({ source_id: answered.sources[0]!.source_id, locator: "L6-L9" })
  expect(read.status === ReadStatus.Ok && new TextDecoder().decode(read.value.bytes)).toBe(
    "Turn 1 of 2, by investigator/investigator:\n> Are large exports compressed?\nTurn 2 of 2, by human/dana, the Final Resolution of the Review:\n> No, they are not.",
  )
  // The scripted model has no step left: a replay is recovered from the commit.
  expect(await ingestion.human.deliver(signal)).toEqual(answered)
  const changed = { ...signal, turns: [turns[0]!, { ...turns[1]!, text: "Yes." }] }
  expect(await ingestion.human.deliver(changed)).toEqual({
    status: AdmissionStatus.Rejected,
    rejection: { status: MutationStatus.IdempotencyMismatch, operation_id: "human-answer-1" },
  })
  const { commits, sources } = await contents()
  expect([commits!.length, sources!.length]).toEqual([2, 2])
})

// The path of a frozen resolution, without the store that will keep it (#33).
test("a resolution survives a failed and an empty admission, and its citations lead from the stored Source to the exact Beliefs", async () => {
  const conclusion = extracted({ claim: "Only large exports stay uncompressed", evidence: [{ lines: "L13", quote: "Only large exports stay uncompressed." }] })
  const steps: ScriptedStep[] = [answer(extracted(), NEGATION), { error: OperationErrorCode.Refused }, answer(), answer(conclusion)]
  const { core, ingestion } = setUp(steps)
  const [csv, plain] = admittedOf(await ingestion.text.deliver(DOC)).commit.changes.map(({ after }) => after) as [BeliefRef, BeliefRef]
  const [ana, ben] = ["ana", "ben"].map(id => ({ kind: ActorKind.Human, id })) as [ActorRef, ActorRef]
  const ticket: Ticket = {
    id: "T-1",
    candidate: { operationId: "investigate-1", output: { resultIndex: 0, outputIndex: 0 } },
    proposer: INVESTIGATOR,
    target: plain,
    question: "Should large exports be compressed?",
    reason: "They are slow to load",
    classification: "open_question",
    delivery: "board",
    basis: { source_refs: [], premise_refs: [plain], reason: "The page says so" },
    reads: [],
    approval: { runId: "review-1", sequence: 3 },
    tags: [],
    publishedAt: "2026-02-02T10:00:00.000Z",
  }
  const snapshot = JSON.stringify({
    ticketId: "T-1",
    resolver: ana,
    conclusion: "Only large exports stay uncompressed.",
    discussion: [
      { speaker: ben, text: "@ana, both of these hold?", createdAt: "2026-02-02T11:00:00.000Z", mentions: [ana], references: [csv, plain] },
      { speaker: ana, text: "Yes, on purpose.", createdAt: "2026-02-02T11:05:00.000Z" },
    ],
    resolvedAt: "2026-02-02T12:00:00.000Z",
  })
  // Every attempt starts from the stored snapshot, as after a restart.
  const attempt = () => ingestion.human.deliver(resolutionSignal(ticket, Resolution.parse(JSON.parse(snapshot))))
  const before = await contents()
  expect(await attempt()).toMatchObject({ status: AdmissionStatus.Failed })
  expect(await attempt()).toEqual({ status: AdmissionStatus.Empty })
  expect(await contents()).toEqual(before)

  const admitted = admittedOf(await attempt())
  expect(admitted.commit.operation_id).toBe("human-resolution-T-1")
  expect(await attempt()).toEqual(admitted)
  expect((await contents()).sources).toHaveLength(2)
  expect(JSON.stringify(Resolution.parse(JSON.parse(snapshot)))).toBe(snapshot)

  const read = await core.readSource({ source_id: admitted.sources[0]!.source_id })
  const text = read.status === ReadStatus.Ok ? new TextDecoder().decode(read.value.bytes) : ""
  expect(text).toContain(`Turn 2 of 4, by human/ben, citing ${beliefKey(csv)} and ${beliefKey(plain)}:\n> @ana, both of these hold?\n`)
  expect(text).not.toContain("2026-02-02")
  for (const [, id, revision] of text.matchAll(/(\S+)@(\d+)(?= and |:)/g)) {
    expect(await core.get({ belief_id: id!, revision: Number(revision) })).toMatchObject({ status: ReadStatus.Ok })
  }
})

test("an uncertain Final Resolution through the intake leaves every table unchanged", async () => {
  const { ingestion } = setUp([answer()])
  const before = await contents()
  const dana = { kind: ActorKind.Human, id: "dana" }
  const signal = {
    submissionId: "uncertain-1",
    author: dana,
    reviewId: "R-2",
    target: { belief_id: "b-1", revision: 1 },
    turns: [
      { speaker: INVESTIGATOR, text: "Is the restricted default intentional?" },
      { speaker: dana, text: "Maybe. I would need to check with the team." },
    ],
  }
  expect(await ingestion.human.taskIdOf(signal)).toBe("human-uncertain-1")
  expect(await ingestion.human.deliver(signal)).toEqual({ status: AdmissionStatus.Empty })
  expect(await contents()).toEqual(before)
})

test("a replay at another time is the same capture, and another coverage of the same bytes is a new one", async () => {
  const { ingestion } = setUp([answer(extracted()), answer(extracted())])
  const first = admittedOf(await ingestion.text.deliver({ ...DOC, capturedAt: "2026-01-01T00:00:00.000Z" }))
  expect(await ingestion.text.deliver({ ...DOC, capturedAt: "2026-06-01T00:00:00.000Z" })).toEqual(first)
  const wider = admittedOf(await ingestion.text.deliver({ ...DOC, coverage: "The whole document." }))
  expect(wider.sources).not.toEqual(first.sources)
  const { commits, sources } = await contents()
  expect([commits!.length, sources!.length]).toEqual([2, 2])
})
