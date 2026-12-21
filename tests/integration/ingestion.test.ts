// The Ingestion module, Lifecycle, Runner, trace recorder and PostgreSQL are real. The model is SIMULATED by a
// ScriptedModel, so these tests prove admission and recovery, not extraction quality.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { ActorKind, AdmissionStatus, type AdmissionResult, MutationStatus, OperationError, OperationErrorCode, ReadStatus } from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createTraceReader } from "../../src/modules/trace"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { RecordingReviewDesk } from "../doubles/interaction"
import { answer, extracted, ingestionHarness, type Lifecycle, operationsIn } from "../ingestion-harness"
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
