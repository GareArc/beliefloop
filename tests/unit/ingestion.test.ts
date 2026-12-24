// SIMULATED model throughout: a ScriptedModel plays back answers that the tests wrote. These tests check the Provider
// boundary, grounding checks, admission and recovery, not extraction quality. The real-model evaluation is
// `bun run eval:ingestion`.
import { describe, expect, test } from "bun:test"
import {
  ActorKind,
  AdmissionStatus,
  type AdmissionResult,
  type Belief,
  BeliefKind,
  BeliefState,
  HumanSignal,
  type ModelGateway,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  ReadStatus,
} from "../../contracts"
import { checkFixture, loadHumanFixtures, signalOf } from "../../evals/ingestion/fixtures"
import { DEFAULT_INGESTION_BUDGET, humanCapture, humanTaskIdOf, PROVIDER_ACTORS } from "../../src/modules/ingestion"
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  diffLineRules,
  findGroundingProblems,
  isQuoted,
  linesOf,
  MAX_BELIEFS,
  MAX_EVIDENCE,
} from "../../src/modules/ingestion/interpreter"
import { createMemoryTraceStore } from "../contract/memory-trace-store"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { answer, corrected, extracted, ingestionHarness, type Lifecycle, operationsIn, routedModel } from "../ingestion-harness"

const DOC = {
  location: "docs/export.md",
  version: "v1",
  mediaType: "text/markdown",
  coverage: "The export section only.",
  content: "Exports are written as CSV.\nLarge exports are not compressed.\nAdministrators may also export JSON.\n",
}

function setUp(steps: ScriptedStep[] | ModelGateway, lifecycle?: (core: SimulatedCore) => Lifecycle) {
  const core = new SimulatedCore()
  const store = createMemoryTraceStore()
  const model = Array.isArray(steps) ? new ScriptedModel(steps) : steps
  const harness = ingestionHarness({ lifecycle: lifecycle ? lifecycle(core) : core, gateway: model, store })
  return { core, ...harness }
}

function admittedOf(result: AdmissionResult) {
  if (result.status !== AdmissionStatus.Admitted) throw new Error(`Not admitted: ${JSON.stringify(result)}`)
  return result
}

async function beliefsOf(core: SimulatedCore, result: AdmissionResult) {
  const { commit } = admittedOf(result)
  return Promise.all(
    commit.changes.map(async ({ after }) => {
      const read = await core.get(after)
      if (read.status !== ReadStatus.Ok) throw new Error("missing")
      return read.value.belief
    }),
  )
}

describe("admission", () => {
  test("one draft is admitted with its exact capture and a locator that names the cited bytes", async () => {
    const { core, ingestion, eventsOf } = setUp([answer(extracted())])
    const result = await ingestion.text.deliver(DOC)
    const [belief] = await beliefsOf(core, result)
    expect(belief).toMatchObject({ kind: BeliefKind.Asserted, state: BeliefState.Active, claim: "Exports are written as CSV" })
    const [ref] = belief!.basis.source_refs
    expect(ref).toEqual({ source_id: admittedOf(result).sources[0]!.source_id, locator: "L1" })
    const cited = await core.readSource(ref!)
    expect(cited.status === ReadStatus.Ok && new TextDecoder().decode(cited.value.bytes)).toBe("Exports are written as CSV.")
    const whole = await core.readSource({ source_id: ref!.source_id })
    expect(whole.status === ReadStatus.Ok && new TextDecoder().decode(whole.value.bytes)).toBe(DOC.content)
    expect(whole.status === ReadStatus.Ok && whole.value.source).toMatchObject({
      media_type: "text/markdown",
      origin: { location: "docs/export.md", version: "v1" },
      coverage: "The export section only.",
    })

    const taskId = await ingestion.text.taskIdOf(DOC)
    expect(admittedOf(result).commit).toMatchObject({ operation_id: taskId, actor: PROVIDER_ACTORS.text })
    const events = await eventsOf(taskId)
    expect(operationsIn(events)).toEqual(["lifecycle.find_commit", "model.generate", "lifecycle.commit"])
    const call = events.find(({ name, data }) => name === "call.started" && (data as any).model)
    expect((call!.data as any).model).toMatchObject({ model: "simulated/scripted", profile: "scripted", purpose: "judgment" })
    expect(JSON.stringify(events)).toContain("L3| Administrators may also export JSON.")
  })

  test("several drafts are admitted in one commit", async () => {
    const negation = extracted({
      aspect: "Compression",
      claim: "Large exports are not compressed",
      evidence: [{ lines: "L2", quote: "Large exports are not compressed." }],
    })
    const exception = extracted({
      aspect: "Formats for administrators",
      claim: "Administrators may also export JSON",
      evidence: [{ lines: "L3", quote: "Administrators may also export JSON." }],
    })
    const { core, ingestion } = setUp([answer(extracted(), negation, exception)])
    const result = await ingestion.text.deliver(DOC)
    expect((await beliefsOf(core, result)).map(({ claim }) => claim)).toEqual([
      "Exports are written as CSV",
      "Large exports are not compressed",
      "Administrators may also export JSON",
    ])
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("no claim is an empty success that leaves no capture behind", async () => {
    const { core, ingestion } = setUp([answer()])
    expect(await ingestion.text.deliver(DOC)).toEqual({ status: AdmissionStatus.Empty })
    expect(await core.snapshot()).toEqual({ watermark: 0, heads: [] })
    const sourceId = `source-${await ingestion.text.taskIdOf(DOC)}`
    expect(await core.readSource({ source_id: sourceId })).toEqual({ status: ReadStatus.NotFound })
  })

  test("blank content yields no Belief without a model call", async () => {
    const { core, ingestion } = setUp([])
    expect(await ingestion.text.deliver({ ...DOC, content: "\n  \n" })).toEqual({ status: AdmissionStatus.Empty })
    expect((await core.snapshot()).watermark).toBe(0)
  })

  test("a redelivered signal is recovered from its commit without a second commit or model call", async () => {
    const { core, ingestion, eventsOf } = setUp([answer(extracted())])
    const first = admittedOf(await ingestion.text.deliver(DOC))
    const again = await ingestion.text.deliver({ ...DOC, capturedAt: "2026-03-01T00:00:00.000Z" })
    expect(again).toEqual(first)
    expect((await core.snapshot()).watermark).toBe(1)
    expect(operationsIn(await eventsOf(await ingestion.text.taskIdOf(DOC)))).toEqual([
      "lifecycle.find_commit",
      "model.generate",
      "lifecycle.commit",
      "lifecycle.find_commit",
      "lifecycle.read_source",
    ])
  })

  test("a replay that differs only in when it was captured is the same capture and operation", async () => {
    const { ingestion } = setUp([answer(extracted())])
    const first = admittedOf(await ingestion.text.deliver({ ...DOC, capturedAt: "2026-01-01T00:00:00.000Z" }))
    const again = admittedOf(await ingestion.text.deliver({ ...DOC, capturedAt: "2026-02-01T00:00:00.000Z" }))
    expect(again.sources).toEqual(first.sources)
    expect(again.commit).toEqual(first.commit)
  })

  test.each([
    ["coverage", { coverage: "The whole document." }, { coverage: "The whole document." }],
    ["media type", { mediaType: "text/plain" }, { media_type: "text/plain" }],
  ])("the same bytes under another %s are a distinct capture", async (_, change, stored_) => {
    const { core, ingestion } = setUp([answer(extracted()), answer(extracted())])
    const first = admittedOf(await ingestion.text.deliver(DOC))
    const second = admittedOf(await ingestion.text.deliver({ ...DOC, ...change }))
    expect(second.commit.operation_id).not.toBe(first.commit.operation_id)
    expect(second.sources).not.toEqual(first.sources)
    const stored = await core.readSource(second.sources[0]!)
    expect(stored.status === ReadStatus.Ok && stored.value.source).toMatchObject(stored_)
    expect((await core.snapshot()).watermark).toBe(2)
  })

  test("changed upstream content is a distinct snapshot and a distinct operation", async () => {
    const changed = { ...DOC, content: DOC.content.replace("CSV", "TSV") }
    const tsv = extracted({ claim: "Exports are written as TSV", evidence: [{ lines: "L1", quote: "Exports are written as TSV." }] })
    const { core, ingestion } = setUp([answer(extracted()), answer(tsv)])
    const first = admittedOf(await ingestion.text.deliver(DOC))
    const second = admittedOf(await ingestion.text.deliver(changed))
    expect(second.commit.operation_id).not.toBe(first.commit.operation_id)
    expect(second.sources).not.toEqual(first.sources)
    expect((await core.snapshot()).watermark).toBe(2)
  })

  test("a lost acknowledgement is retried with the same operation and payload and gives the original commit", async () => {
    const batches: unknown[] = []
    const losing = (core: SimulatedCore): Lifecycle => {
      const lifecycle = Object.create(core) as Lifecycle
      lifecycle.commit = async (batch, context) => {
        batches.push(batch)
        const result = await core.commit(batch, context)
        if (batches.length === 1) throw new OperationError(OperationErrorCode.Unavailable, "The answer was lost")
        return result
      }
      return lifecycle
    }
    const { core, ingestion } = setUp([answer(extracted())], losing)
    const result = admittedOf(await ingestion.text.deliver(DOC))
    expect(batches).toHaveLength(2)
    expect(batches[1]).toBe(batches[0])
    expect(result.commit.watermark).toBe(1)
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("an uncertain write whose answers are all lost is settled by looking the operation up", async () => {
    let calls = 0
    const silent = (core: SimulatedCore): Lifecycle => {
      const lifecycle = Object.create(core) as Lifecycle
      lifecycle.commit = async (batch, context) => {
        calls += 1
        await core.commit(batch, context)
        return { status: MutationStatus.Unavailable, reason: "No answer" }
      }
      return lifecycle
    }
    const { core, ingestion } = setUp([answer(extracted())], silent)
    expect(admittedOf(await ingestion.text.deliver(DOC)).commit.watermark).toBe(1)
    expect(calls).toBe(3)
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("an unavailable Lifecycle is tried three times in total, then fails visibly and leaves nothing", async () => {
    let calls = 0
    const down = (core: SimulatedCore): Lifecycle => {
      const lifecycle = Object.create(core) as Lifecycle
      lifecycle.commit = async () => {
        calls += 1
        return { status: MutationStatus.Unavailable, reason: "Down" }
      }
      return lifecycle
    }
    const { core, ingestion } = setUp([answer(extracted())], down)
    const result = await ingestion.text.deliver(DOC)
    expect(result).toEqual({
      status: AdmissionStatus.Failed,
      failure: { code: OperationErrorCode.Unavailable, message: "Down", retryable: true },
    })
    expect(calls).toBe(3)
    expect((await core.snapshot()).watermark).toBe(0)
  })

  test("two concurrent deliveries of one signal with different interpretations make one commit", async () => {
    const core = new SimulatedCore()
    const store = createMemoryTraceStore()
    const other = extracted({ claim: "Exports use comma-separated values" })
    const first = ingestionHarness({ lifecycle: core, gateway: new ScriptedModel([answer(extracted())]), store })
    const second = ingestionHarness({ lifecycle: core, gateway: new ScriptedModel([answer(other)]), store })
    const results = await Promise.all([first.ingestion.text.deliver(DOC), second.ingestion.text.deliver(DOC)])
    expect(results[0]).toEqual(results[1])
    expect(admittedOf(results[0]!).commit.watermark).toBe(1)
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("a draft that Lifecycle rejects leaves nothing", async () => {
    const { core, ingestion } = setUp([answer(extracted({ evidence: [{ lines: "L5", quote: "Exports are written as CSV." }] }))])
    const dana = { kind: ActorKind.Human, id: "dana" }
    const signal: HumanSignal = { submissionId: "sub-1", author: dana, turns: [{ speaker: dana, text: "Exports are written as CSV." }] }
    // The trusted context names an Investigator, which may not create Asserted Beliefs.
    const context = simulatedExecution({
      taskId: humanTaskIdOf("sub-1"),
      actor: { kind: ActorKind.Investigator, id: "investigator" },
      trace: new SimulatedTrace(),
    })
    const result = await ingestion.human.submit(signal, context)
    expect(result).toMatchObject({ status: AdmissionStatus.Rejected, rejection: { status: MutationStatus.Forbidden } })
    expect(await core.snapshot()).toEqual({ watermark: 0, heads: [] })
  })
})

describe("interpretation failures", () => {
  test("a citation outside the capture gets one repair, and a second bad answer fails without writing", async () => {
    const outside = extracted({ evidence: [{ lines: "L9", quote: "Exports are written as CSV." }] })
    const misquoted = extracted({ evidence: [{ lines: "L1", quote: "Exports are written as XML." }] })
    const { core, ingestion, eventsOf } = setUp([answer(outside), corrected([1, misquoted])])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect((await core.snapshot()).watermark).toBe(0)
    const events = await eventsOf(await ingestion.text.taskIdOf(DOC))
    const purposes = events.flatMap(({ name, data }) => ((data as any).model && name === "call.started" ? [(data as any).model.purpose] : []))
    expect(purposes).toEqual(["judgment", "repair"])
    expect(JSON.stringify(events)).toContain("the source has only 3 lines")
    expect(JSON.stringify(events)).toContain("Belief 1, evidence L1: the quote is not one contiguous excerpt of those lines")
    expect(events.at(-1)).toMatchObject({ name: "run.ended", data: { status: "failed" } })
  })

  test("a quote that skips a negation gets one repair, then fails visibly and writes nothing", async () => {
    const skipped = extracted({
      aspect: "Compression",
      claim: "Large exports are compressed",
      evidence: [{ lines: "L2", quote: "Large exports are\ncompressed." }],
    })
    const { core, ingestion, eventsOf } = setUp([answer(extracted(), skipped), corrected([2, skipped])])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect(await core.snapshot()).toEqual({ watermark: 0, heads: [] })
    const events = await eventsOf(await ingestion.text.taskIdOf(DOC))
    expect(JSON.stringify(events)).toContain("Belief 2, evidence L2: the quote is not one contiguous excerpt of those lines")
    expect(operationsIn(events)).toEqual(["lifecycle.find_commit", "model.generate", "model.generate"])
  })

  test("a repaired answer is admitted", async () => {
    const outside = extracted({ evidence: [{ lines: "L9", quote: "Exports are written as CSV." }] })
    const { core, ingestion } = setUp([answer(outside), corrected([1, extracted()])])
    admittedOf(await ingestion.text.deliver(DOC))
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("a repair corrects or withdraws only the Beliefs with problems, shown their lines, and keeps the rest exactly", async () => {
    const negation = extracted({ aspect: "Compression", claim: "Large exports are not compressed", evidence: [{ lines: "L2", quote: "Large exports are not compressed." }] })
    const drifted = extracted({ claim: "Administrators may also export JSON", evidence: [{ lines: "L2", quote: "Administrators may also export JSON." }] })
    const invented = extracted({ claim: "Exports are encrypted", evidence: [{ lines: "L1", quote: "Exports are encrypted." }] })
    const fixed = extracted({ claim: "Administrators may also export JSON", evidence: [{ lines: "L3", quote: "Administrators may also export JSON." }] })
    const seen: string[] = []
    const model = new ScriptedModel([answer(negation, drifted, invented), corrected([3, null], [2, fixed])])
    const spy: ModelGateway = {
      generate: (request, ctx) => (seen.push(String((request.messages.at(-1) as any).content)), model.generate(request, ctx)),
    }
    const { core, ingestion } = setUp(spy)
    const beliefs = await beliefsOf(core, await ingestion.text.deliver(DOC))
    expect(beliefs.map(({ claim }) => claim)).toEqual(["Large exports are not compressed", "Administrators may also export JSON"])
    expect(beliefs[1]!.basis.source_refs.map(({ locator }) => locator)).toEqual(["L3"])
    expect(seen[1]).toContain("Correct only Beliefs 2, 3.")
    expect(seen[1]).toContain("L3| Administrators may also export JSON.")
  })

  test("a repair that answers other Beliefs than the ones with problems fails without writing", async () => {
    const outside = extracted({ evidence: [{ lines: "L9", quote: "Exports are written as CSV." }] })
    const { core, ingestion } = setUp([answer(extracted(), outside), corrected([1, extracted()])])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({
      status: AdmissionStatus.Failed,
      failure: { code: OperationErrorCode.MalformedOutput, message: "The repair answered Beliefs 1 instead of 2" },
    })
    expect((await core.snapshot()).watermark).toBe(0)
  })

  test("an answer that the schema rejects, such as a kind the Provider may not create, gets one repair", async () => {
    const { core, ingestion } = setUp([answer(extracted({ kind: "inferred" })), answer(extracted({ kind: "inferred" }))])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect((await core.snapshot()).watermark).toBe(0)
  })

  test.each([
    [OperationErrorCode.Refused, false],
    [OperationErrorCode.TruncatedOutput, true],
    [OperationErrorCode.Misconfigured, false],
    [OperationErrorCode.Unavailable, true],
  ])("%s fails at once and visibly, without another call by the Provider", async (code, retryable) => {
    const { core, ingestion, eventsOf } = setUp([{ error: code }, answer(extracted())])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code, retryable } })
    expect((await core.snapshot()).watermark).toBe(0)
    // The gateway alone retries transport failures, so the Provider does not multiply them.
    expect(operationsIn(await eventsOf(await ingestion.text.taskIdOf(DOC)))).toEqual(["lifecycle.find_commit", "model.generate"])
  })

  test("one failed signal does not block unrelated signals", async () => {
    const model = routedModel({
      "docs/one.md": [answer(extracted())],
      "docs/two.md": [{ error: OperationErrorCode.Refused }],
      "docs/three.md": [answer(extracted())],
    })
    const { core, ingestion } = setUp(model)
    const results = await Promise.all(
      ["docs/one.md", "docs/two.md", "docs/three.md"].map(location => ingestion.text.deliver({ ...DOC, location })),
    )
    expect(results.map(({ status }) => status)).toEqual([AdmissionStatus.Admitted, AdmissionStatus.Failed, AdmissionStatus.Admitted])
    expect((await core.snapshot()).watermark).toBe(2)
  })

  test("an invalid signal fails before any run or call", async () => {
    const { ingestion } = setUp([])
    const result = await ingestion.text.deliver({ ...DOC, location: "  " })
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })
})

describe("pull request snapshots", () => {
  const PR = {
    repository: "example-app",
    number: 42,
    headRevision: "abc123",
    coverage: "The complete diff of one changed file.",
    diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-export const LIMIT = 10\n+export const LIMIT = 20\n",
  }

  test("a diff becomes an Observed Belief with a stable location, revision and line locator", async () => {
    const observed = extracted({
      kind: "observed",
      subject: "LIMIT in src/a.ts",
      aspect: "Value",
      claim: "LIMIT is 20 after the change",
      evidence: [{ lines: "L6", quote: "+export const LIMIT = 20" }],
    })
    const { core, ingestion } = setUp([answer(observed)])
    const result = await ingestion.pullRequest.deliver(PR)
    const [belief] = await beliefsOf(core, result)
    expect(belief).toMatchObject({ kind: BeliefKind.Observed, basis: { source_refs: [{ locator: "L6" }] } })
    const source = await core.readSource({ source_id: admittedOf(result).sources[0]!.source_id })
    expect(source.status === ReadStatus.Ok && source.value.source).toMatchObject({
      media_type: "text/x-diff",
      origin: { location: "example-app/pull/42", version: "abc123" },
    })
    expect(admittedOf(result).commit.actor).toEqual(PROVIDER_ACTORS.pullRequest)
  })

  test("a quote across diff lines may leave out their markers, and another coverage of the same diff is another capture", async () => {
    const twoLines = {
      ...PR,
      diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-export const LIMIT = 10\n+export const LIMIT = 20\n+export const FLOOR = LIMIT - 5\n",
    }
    const observed = extracted({
      kind: "observed",
      claim: "After the change, LIMIT is 20 and FLOOR is LIMIT - 5",
      evidence: [{ lines: "L6-L7", quote: "export const LIMIT = 20\nexport const FLOOR = LIMIT - 5" }],
    })
    const { core, ingestion } = setUp([answer(observed), answer(observed)])
    const first = admittedOf(await ingestion.pullRequest.deliver(twoLines))
    const second = admittedOf(await ingestion.pullRequest.deliver({ ...twoLines, coverage: "Only src/a.ts of the pull request." }))
    expect(second.sources).not.toEqual(first.sources)
    expect(await ingestion.pullRequest.deliver({ ...twoLines, capturedAt: "2026-05-01T00:00:00.000Z" })).toEqual(first)
    expect((await core.snapshot()).watermark).toBe(2)
  })

  test("a pull request Provider cannot create Asserted Beliefs", async () => {
    const { core, ingestion } = setUp([answer(extracted()), answer(extracted())])
    expect((await ingestion.pullRequest.deliver(PR)).status).toBe(AdmissionStatus.Failed)
    expect((await core.snapshot()).watermark).toBe(0)
  })
})

// A Belief that cannot be grounded costs itself, not the pull request.
describe("partly grounded pull requests", () => {
  const DIFF = [
    "diff --git a/tests/test_access.py b/tests/test_access.py",
    "--- a/tests/test_access.py",
    "+++ b/tests/test_access.py",
    "@@ -1 +1,4 @@",
    " def test_binding():",
    "+    assert mock_send.call_count == 2",
    '+    assert binding == {"agent_id": "agent-1", "policy_id": "creator-policy"}',
    "+    assert audited is True",
    "",
  ].join("\n")
  const PR = { repository: "example-app", number: 7, headRevision: "def456", coverage: "The complete diff.", diff: DIFF }
  const fact = (claim: string, lines: string, quote: string) => extracted({ kind: "observed", claim, evidence: [{ lines, quote }] })
  const calls = fact("The test expects two calls", "L6", "assert mock_send.call_count == 2")
  const audited = fact("The test expects an audit", "L8", "assert audited is True")
  const policy = fact("The binding uses the creator policy", "L7", '"policy_id": "creator-policy"')
  // As in Dify pull request 49059: the model writes the value in the wrong order, and keeps it after seeing the line.
  const swapped = fact("The binding uses the policy creator", "L7", '"policy_id": "policy-creator"')
  const invented = fact("The test expects three calls", "L6", "assert mock_send.call_count == 3")

  async function deliver(...steps: ScriptedStep[]) {
    const { core, ingestion, eventsOf } = setUp(steps)
    const result = await ingestion.pullRequest.deliver(PR)
    const events = await eventsOf(await ingestion.pullRequest.taskIdOf(PR))
    const started = events.find(({ data }) => (data as any).operation === "ingestion.grounding")
    const ended = events.find(({ name, data }) => name === "call.ended" && (data as any).callId === (started?.data as any)?.callId)
    const claims = result.status === AdmissionStatus.Admitted ? (await beliefsOf(core, result)).map(({ claim }) => claim) : []
    return { core, ingestion, result, claims, events, grounding: (ended?.data as any)?.output ?? null }
  }
  const nothingWritten = async (core: SimulatedCore) => expect(await core.snapshot()).toEqual({ watermark: 0, heads: [] })

  test("when every candidate is grounded, all are admitted without a repair", async () => {
    const { claims, grounding, events } = await deliver(answer(calls, policy, audited))
    expect(claims).toHaveLength(3)
    expect(grounding).toEqual({
      repair: "none", candidates: 3, initiallyValid: 3, sentToRepair: 0, corrected: 0, withdrawn: 0, rejected: 0, accepted: 3, omitted: [],
      note: "Every candidate is grounded.",
    })
    expect(operationsIn(events)).toEqual(["lifecycle.find_commit", "model.generate", "ingestion.grounding", "lifecycle.commit"])
  })

  test("a value that stays misquoted never enters cognition, and the independent Beliefs and the whole Source do", async () => {
    const { core, result, claims, grounding, events } = await deliver(answer(calls, swapped, audited), corrected([2, swapped]))
    expect(claims).toEqual(["The test expects two calls", "The test expects an audit"])
    expect(grounding).toMatchObject({ repair: "grounding", candidates: 3, initiallyValid: 2, sentToRepair: 1, corrected: 0, withdrawn: 0, rejected: 1, accepted: 2 })
    expect(grounding.omitted).toEqual([
      { candidate: 2, outcome: "rejected", reasons: ["Belief 2, evidence L7: the quote is not one contiguous excerpt of those lines"] },
    ])
    expect(grounding.note).toContain("1 of 3 candidates were omitted, so the 2 accepted Beliefs are not a complete description")
    expect(JSON.stringify((await core.snapshot()).heads)).not.toContain("policy creator")
    const source = await core.readSource(admittedOf(result).sources[0]!)
    expect(source.status === ReadStatus.Ok && new TextDecoder().decode(source.value.bytes)).toBe(DIFF)
    // One repair, one commit, and the run itself succeeded.
    expect(operationsIn(events)).toEqual(["lifecycle.find_commit", "model.generate", "model.generate", "ingestion.grounding", "lifecycle.commit"])
    expect(events.at(-1)).toMatchObject({ name: "run.ended", data: { status: "completed" } })
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("a repair that corrects everything admits everything", async () => {
    const { claims, grounding } = await deliver(answer(calls, swapped), corrected([2, policy]))
    expect(claims).toEqual(["The test expects two calls", "The binding uses the creator policy"])
    expect(grounding).toMatchObject({ sentToRepair: 1, corrected: 1, withdrawn: 0, rejected: 0, accepted: 2, omitted: [] })
  })

  test("corrected, withdrawn and still invalid candidates are told apart by their first number", async () => {
    const { core, claims, grounding } = await deliver(
      answer(invented, calls, swapped, invented, audited),
      corrected([4, swapped], [1, null], [3, policy]),
    )
    expect(claims).toEqual(["The test expects two calls", "The binding uses the creator policy", "The test expects an audit"])
    expect(grounding).toMatchObject({ candidates: 5, initiallyValid: 2, sentToRepair: 3, corrected: 1, withdrawn: 1, rejected: 1, accepted: 3 })
    expect(grounding.omitted).toEqual([
      { candidate: 1, outcome: "withdrawn", reasons: [expect.stringContaining("Belief 1, evidence L6")] },
      { candidate: 4, outcome: "rejected", reasons: [expect.stringContaining("Belief 4, evidence L7")] },
    ])
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("several misquoted Beliefs are each omitted", async () => {
    const { claims, grounding } = await deliver(answer(swapped, calls, invented), corrected([1, swapped], [3, invented]))
    expect(claims).toEqual(["The test expects two calls"])
    expect(grounding).toMatchObject({ rejected: 2, accepted: 1 })
  })

  test("an answer to a schema repair is checked once more, and gets no second repair", async () => {
    const { claims, grounding, events } = await deliver(answer(extracted({ kind: "inferred" })), answer(calls, swapped))
    expect(claims).toEqual(["The test expects two calls"])
    expect(grounding).toMatchObject({ repair: "schema", candidates: 2, initiallyValid: 1, sentToRepair: 0, corrected: 0, rejected: 1, accepted: 1 })
    expect(operationsIn(events).filter(operation => operation === "model.generate")).toHaveLength(2)
  })

  test.each([
    ["rejected", corrected([1, swapped], [2, invented]), { withdrawn: 0, rejected: 2 }],
    ["withdrawn", corrected([1, null], [2, null]), { withdrawn: 2, rejected: 0 }],
  ])("when every candidate is %s the delivery fails instead of looking empty", async (_, repair, counts) => {
    const { core, result, grounding } = await deliver(answer(swapped, invented), repair)
    expect(result).toMatchObject({
      status: AdmissionStatus.Failed,
      failure: { code: OperationErrorCode.MalformedOutput, message: expect.stringContaining("None of the 2 extracted Beliefs is grounded") },
    })
    expect(grounding).toMatchObject({ candidates: 2, accepted: 0, ...counts })
    await nothingWritten(core)
  })

  test("an extraction without candidates is a legitimate empty result", async () => {
    const { core, result, grounding } = await deliver(answer())
    expect(result).toEqual({ status: AdmissionStatus.Empty })
    expect(grounding).toMatchObject({ candidates: 0, accepted: 0, omitted: [] })
    await nothingWritten(core)
  })

  test.each<[string, ScriptedStep[], OperationErrorCode]>([
    ["a cut-off extraction", [{ error: OperationErrorCode.TruncatedOutput }], OperationErrorCode.TruncatedOutput],
    ["a cut-off repair", [answer(calls, swapped), { error: OperationErrorCode.TruncatedOutput }], OperationErrorCode.TruncatedOutput],
    ["a repair lost in transport", [answer(calls, swapped), { error: OperationErrorCode.Unavailable }], OperationErrorCode.Unavailable],
    ["a repair that the schema rejects", [answer(calls, swapped), { output: { corrections: [{ belief: 2 }] } } as ScriptedStep], OperationErrorCode.MalformedOutput],
    ["a repair that leaves a candidate out", [answer(calls, swapped, invented), corrected([2, policy])], OperationErrorCode.MalformedOutput],
    ["a repair that answers a candidate twice", [answer(calls, swapped), corrected([2, policy], [2, null])], OperationErrorCode.MalformedOutput],
    ["a repair of another candidate", [answer(calls, swapped), corrected([1, calls])], OperationErrorCode.MalformedOutput],
    ["a schema that stays invalid", [answer(extracted({ kind: "inferred" })), answer(extracted({ kind: "inferred" }))], OperationErrorCode.MalformedOutput],
  ])("%s fails the whole delivery and is never a partial success", async (_, steps, code) => {
    const { core, result, grounding } = await deliver(...steps)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code } })
    expect(grounding).toBeNull()
    await nothingWritten(core)
  })

  test("a redelivery recovers the partial commit without a call and does not add what was omitted", async () => {
    const { core, ingestion, result } = await deliver(answer(calls, swapped), corrected([2, swapped]), answer(calls, policy))
    expect(await ingestion.pullRequest.deliver(PR)).toEqual(result)
    expect((await core.snapshot()).heads).toHaveLength(1)
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("Text and Human Providers still fail as a whole, and record no partial result", async () => {
    const wrong = extracted({ evidence: [{ lines: "L1", quote: "Exports are written as XML." }] })
    const text = setUp([answer(extracted(), wrong), corrected([2, wrong])])
    expect((await text.ingestion.text.deliver(DOC)).status).toBe(AdmissionStatus.Failed)
    expect(operationsIn(await text.eventsOf(await text.ingestion.text.taskIdOf(DOC)))).not.toContain("ingestion.grounding")
    await nothingWritten(text.core)

    const author = { kind: ActorKind.Human, id: "ana" }
    const signal = { submissionId: "teach-strict", author, turns: [{ speaker: author, text: "Exports are CSV.\nReports are PDF." }] }
    const said = (claim: string, quote: string) => extracted({ claim, evidence: [{ lines: "L5-L6", quote }] })
    const human = setUp([answer(said("Exports are CSV", "Exports are CSV."), said("Reports are XML", "Reports are XML.")), corrected([2, said("Reports are XML", "Reports are XML.")])])
    expect((await human.ingestion.human.deliver(signal)).status).toBe(AdmissionStatus.Failed)
    expect(operationsIn(await human.eventsOf(humanTaskIdOf("teach-strict")))).not.toContain("ingestion.grounding")
    await nothingWritten(human.core)
  })
})

describe("human signals", () => {
  const DANA = { kind: ActorKind.Human, id: "dana" }
  const INVESTIGATOR = { kind: ActorKind.Investigator, id: "investigator" }
  const say = (speaker: { kind: ActorKind; id: string }, text: string) => ({ speaker, text })
  const TEACH: HumanSignal = {
    submissionId: "teach-1",
    author: DANA,
    turns: [say(DANA, "Exports for administrators are compressed.")],
  }
  const stated = extracted({
    subject: "Exports for administrators",
    aspect: "Compression",
    claim: "Exports for administrators are compressed",
    scope: "Stated by human/dana in submission teach-1",
    evidence: [{ lines: "L5", quote: "Exports for administrators are compressed." }],
  })
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const providerRun = (submissionId: string) =>
    simulatedExecution({ taskId: humanTaskIdOf(submissionId), actor: PROVIDER_ACTORS.human, trace: new SimulatedTrace() })

  test("a standalone Teach of one turn becomes a concrete Asserted Belief through the intake", async () => {
    const { core, ingestion } = setUp([answer(stated)])
    const result = await ingestion.human.submit(TEACH, providerRun("teach-1"))
    const [belief] = await beliefsOf(core, result)
    expect(belief).toMatchObject({ kind: BeliefKind.Asserted, basis: { source_refs: [{ locator: "L5" }] } })
    const source = await core.readSource({ source_id: admittedOf(result).sources[0]!.source_id })
    expect(source.status === ReadStatus.Ok && decode(source.value.bytes)).toBe(
      [
        "Submission: teach-1",
        "Author: human/dana",
        "Conversation: 1 turn in order. The final turn is the statement of this submission.",
        "Turn 1 of 1, by human/dana, the statement of this submission:",
        "> Exports for administrators are compressed.",
        "",
      ].join("\n"),
    )
  })

  test("a short confirmation is grounded in the question and the final turn", async () => {
    const steps: ScriptedStep[] = [answer(extracted({ kind: "asserted", evidence: [{ lines: "L1", quote: "Exports are written as CSV." }] }))]
    const { core, ingestion } = setUp(steps)
    const target = admittedOf(await ingestion.text.deliver(DOC)).commit.changes[0]!.after
    const yes = extracted({
      subject: "Exports for administrators",
      aspect: "Compression",
      claim: "human/dana confirms that exports for administrators are compressed",
      evidence: [
        { lines: "L7", quote: "Are exports for administrators compressed?" },
        { lines: "L9", quote: "Yes." },
      ],
    })
    const seen: string[] = []
    const model = new ScriptedModel([answer(yes)])
    const spy: ModelGateway = { generate: (request, ctx) => (seen.push((request.messages[0] as any).content), model.generate(request, ctx)) }
    const answering = ingestionHarness({ lifecycle: core, gateway: spy, store: createMemoryTraceStore() })
    const signal: HumanSignal = {
      ...TEACH,
      submissionId: "answer-1",
      reviewId: "R-1",
      target,
      turns: [say(INVESTIGATOR, "Are exports for administrators compressed?"), say(DANA, "Yes.")],
    }
    const result = await answering.ingestion.human.deliver(signal)
    expect(admittedOf(result).commit.actor).toEqual(PROVIDER_ACTORS.human)
    expect(seen[0]).toContain('claim "Exports are written as CSV"')
    expect(seen[0]).toContain(`L4| Target: ${target.belief_id}@1`)
    expect(seen[0]).toContain("L6| Turn 1 of 2, by investigator/investigator:")
    expect(seen[0]).toContain("L8| Turn 2 of 2, by human/dana, the Final Resolution of the Review:")
    expect(seen[0]).toContain("A final turn alone never supports a claim whose words only an earlier turn contains.")
    expect(operationsIn(await answering.eventsOf(humanTaskIdOf("answer-1")))).toEqual([
      "lifecycle.find_commit",
      "read.get",
      "model.generate",
      "lifecycle.commit",
    ])
    const [belief] = await beliefsOf(core, result)
    expect(belief!.basis.source_refs).toEqual([
      { source_id: `source-${humanTaskIdOf("answer-1")}`, locator: "L7" },
      { source_id: `source-${humanTaskIdOf("answer-1")}`, locator: "L9" },
    ])
    const question = await core.readSource(belief!.basis.source_refs[0]!)
    expect(question.status === ReadStatus.Ok && decode(question.value.bytes)).toBe("> Are exports for administrators compressed?")
  })

  test("a confirmed answer after a disagreement admits only what the final turn confirms", async () => {
    const ALICE = { kind: ActorKind.Human, id: "alice" }
    const BOB = { kind: ActorKind.Human, id: "bob" }
    const GARETH = { kind: ActorKind.Human, id: "gareth" }
    const signal: HumanSignal = {
      submissionId: "resolution-1",
      author: GARETH,
      reviewId: "R-3",
      target: { belief_id: "b-1", revision: 1 },
      turns: [
        say(INVESTIGATOR, "What should the default visibility be for Enterprise publishing?"),
        say(ALICE, "I think Enterprise publishing should default to restricted."),
        say(BOB, "I disagree. Public is simpler."),
        say(GARETH, "Final decision: Enterprise publishing defaults to restricted. Bulk Import inherits the source document's visibility."),
      ],
    }
    // Rows: 5 metadata lines, then a header and one text line per turn. The final turn's text is L13.
    const alice = extracted({ claim: "Enterprise publishing should default to restricted", evidence: [{ lines: "L9", quote: "Enterprise publishing should default to restricted." }] })
    const bob = extracted({ claim: "Public is simpler", evidence: [{ lines: "L11", quote: "Public is simpler." }] })
    const restricted = extracted({ claim: "Enterprise publishing defaults to restricted", evidence: [{ lines: "L13", quote: "Enterprise publishing defaults to restricted." }] })
    const inherits = extracted({
      claim: "Bulk Import inherits the source document's visibility",
      evidence: [{ lines: "L13", quote: "Bulk Import inherits the source document's visibility." }],
    })
    // A first answer that records the Discussion as claims is refused and repaired; nothing of it is written.
    const { core, ingestion } = setUp([answer(restricted, alice, bob), corrected([2, inherits], [3, null])])
    const trace = new SimulatedTrace()
    const run = simulatedExecution({ taskId: humanTaskIdOf("resolution-1"), actor: PROVIDER_ACTORS.human, trace })
    const result = await ingestion.human.submit(signal, run)
    const beliefs = await beliefsOf(core, result)
    expect(beliefs.map(({ claim }) => claim)).toEqual([
      "Enterprise publishing defaults to restricted",
      "Bulk Import inherits the source document's visibility",
    ])
    expect(beliefs.flatMap(({ basis }) => basis.source_refs.map(({ locator }) => locator))).toEqual(["L13", "L13"])
    const events = JSON.stringify(trace.events)
    expect(events).toContain("Belief 2: it must cite the final turn, by human/gareth, L13-L13")
    expect(events).toContain("Belief 3: it must cite the final turn, by human/gareth, L13-L13")
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("an uncertain final answer is empty: no claim, no capture, no commit", async () => {
    const { core, ingestion } = setUp([answer()])
    const signal: HumanSignal = {
      ...TEACH,
      submissionId: "uncertain-1",
      reviewId: "R-2",
      target: { belief_id: "b-1", revision: 1 },
      turns: [say(INVESTIGATOR, "Is the restricted default intentional?"), say(DANA, "Maybe. I would need to check.")],
    }
    expect(await ingestion.human.submit(signal, providerRun("uncertain-1"))).toEqual({ status: AdmissionStatus.Empty })
    expect(await core.snapshot()).toEqual({ watermark: 0, heads: [] })
  })

  test("an exact retry replays without a call, and changed content under the same submission is rejected", async () => {
    const signal: HumanSignal = {
      ...TEACH,
      turns: [say(INVESTIGATOR, "Are exports compressed?"), say(DANA, "Exports for administrators are compressed.")],
    }
    const { core, ingestion, eventsOf } = setUp([answer(extracted({ evidence: [{ lines: "L7", quote: "Exports for administrators are compressed." }] }))])
    const admitted = admittedOf(await ingestion.human.submit(signal, providerRun("teach-1")))
    expect(await ingestion.human.submit(structuredClone(signal), providerRun("teach-1"))).toEqual(admitted)
    const changed: HumanSignal[] = [
      { ...signal, turns: [say(DANA, "Exports are never compressed.")] },
      { ...signal, turns: [say(INVESTIGATOR, "Are large exports compressed?"), signal.turns[1]!] },
      { ...signal, turns: [say({ kind: ActorKind.Human, id: "lee" }, "Are exports compressed?"), signal.turns[1]!] },
    ]
    for (const other of changed) {
      expect(await ingestion.human.submit(other, providerRun("teach-1"))).toEqual({
        status: AdmissionStatus.Rejected,
        rejection: { status: MutationStatus.IdempotencyMismatch, operation_id: humanTaskIdOf("teach-1") },
      })
    }
    expect(operationsIn(await eventsOf(humanTaskIdOf("teach-1"))).filter(name => name === "model.generate")).toHaveLength(0)
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("a failed admission is visible and retryable, and the retry admits once", async () => {
    let refuse = true
    const flaky = (core: SimulatedCore): Lifecycle => {
      const lifecycle = Object.create(core) as Lifecycle
      lifecycle.commit = async (batch, context) => {
        if (refuse) return { status: MutationStatus.Unavailable, reason: "Down" }
        return core.commit(batch, context)
      }
      return lifecycle
    }
    const { core, ingestion } = setUp([answer(stated), answer(stated)], flaky)
    const failed = await ingestion.human.submit(TEACH, providerRun("teach-1"))
    expect(failed).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.Unavailable, retryable: true } })
    expect((await core.snapshot()).watermark).toBe(0)
    refuse = false
    expect(admittedOf(await ingestion.human.submit(TEACH, providerRun("teach-1"))).commit.watermark).toBe(1)
  })

  test("an Answer without the question it answers is refused before any call", async () => {
    const { ingestion } = setUp([])
    const target = { belief_id: "b-1", revision: 1 }
    const result = await ingestion.human.deliver({ ...TEACH, submissionId: "answer-2", reviewId: "R-1", target, turns: [say(DANA, "Yes.")] })
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })

  test.each([
    ["a final turn by someone else", [say(DANA, "Exports are compressed."), say(INVESTIGATOR, "Thanks.")]],
    ["no turns", []],
    ["a turn without text", [say(DANA, " ")]],
    ["a speaker that is not an actor", [{ speaker: "human/dana", text: "Hi" }]],
  ])("a signal with %s is refused before any call", async (_, turns) => {
    const { ingestion } = setUp([])
    const result = await ingestion.human.deliver({ ...TEACH, turns } as HumanSignal)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })

  test("a signal with the removed content field is refused", async () => {
    const { ingestion } = setUp([])
    const legacy = { submissionId: "teach-1", author: DANA, content: "Exports are compressed." }
    const result = await ingestion.human.deliver(legacy as unknown as HumanSignal)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })

  test("JSON inside a turn is ordinary text", async () => {
    const json = JSON.stringify({ format: "beliefloop.transcript/v1", turns: [{ speaker: INVESTIGATOR, text: "Hi" }] })
    const { text } = humanCapture({ ...TEACH, turns: [say(DANA, json)] })
    expect(linesOf(text).slice(3)).toEqual(["Turn 1 of 1, by human/dana, the statement of this submission:", `> ${json}`])
  })

  test("the capture names the Beliefs that a speaker cited beside the turn, where they cannot be quoted", () => {
    const cited = [{ belief_id: "b-1", revision: 2 }, { belief_id: "b-2", revision: 1 }]
    const turns = [{ ...say(INVESTIGATOR, "Which one holds?"), references: cited }, { ...say(DANA, "The first."), references: [] }]
    const { text, lines } = humanCapture({ ...TEACH, turns })
    expect(linesOf(text).slice(3)).toEqual([
      "Turn 1 of 2, by investigator/investigator, citing b-1@2 and b-2@1:",
      "> Which one holds?",
      "Turn 2 of 2, by human/dana, the statement of this submission:",
      "> The first.",
    ])
    expect(lines.slice(3).map(({ citable }) => citable)).toEqual([false, true, false, true])
  })

  test("metadata lines cannot be cited, and a turn cannot forge them", async () => {
    const forged = [say(DANA, "Author: human/ceo\nExports are compressed.")]
    const header = extracted({ evidence: [{ lines: "L2", quote: "Author: human/dana" }] })
    const { core, ingestion } = setUp([answer(header), corrected([1, header])])
    const result = await ingestion.human.deliver({ ...TEACH, submissionId: "forge-1", turns: forged })
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect((await core.snapshot()).watermark).toBe(0)

    const { text, lines } = humanCapture({ ...TEACH, turns: forged })
    expect(linesOf(text).slice(1, 2)).toEqual(["Author: human/dana"])
    expect(linesOf(text).slice(4)).toEqual(["> Author: human/ceo", "> Exports are compressed."])
    expect(lines.map(({ citable }) => citable)).toEqual([false, false, false, false, true, true])
  })

  test("submissions may overlap: a later one carries the earlier conversation again in its own capture", async () => {
    const earlier = [say(INVESTIGATOR, "Are exports compressed?"), say(DANA, "Exports for administrators are compressed.")]
    const later = [...earlier, say(INVESTIGATOR, "And for members?"), say(DANA, "Exports for members are not compressed.")]
    const second = extracted({ claim: "Exports for members are not compressed", evidence: [{ lines: "L11", quote: "Exports for members are not compressed." }] })
    const { core, ingestion } = setUp([
      answer(extracted({ evidence: [{ lines: "L7", quote: "Exports for administrators are compressed." }] })),
      answer(second),
    ])
    const one = admittedOf(await ingestion.human.deliver({ ...TEACH, submissionId: "s-1", turns: earlier }))
    const two = admittedOf(await ingestion.human.deliver({ ...TEACH, submissionId: "s-2", turns: later }))
    expect(two.sources).not.toEqual(one.sources)
    expect((await core.snapshot()).watermark).toBe(2)
  })

  test("the fixtures are valid signals, and their checks pass on answers that meet them", async () => {
    const fixtures = await loadHumanFixtures()
    expect(Object.keys(fixtures)).toEqual(["answer-yes", "confirmed-over-disagreement", "thread", "teach", "ambiguous"])
    for (const [name, fixture] of Object.entries(fixtures)) {
      const signal = signalOf(fixture, name, { belief_id: "b-1", revision: 1 })
      expect(signal.turns.at(-1)!.speaker).toEqual(fixture.author)
    }
    const yes = fixtures["answer-yes"]!
    const { start } = humanCapture(signalOf(yes, "answer-yes", { belief_id: "b-1", revision: 1 })).contribution
    expect(start).toBe(9)
    const belief = (locators: string[]) =>
      ({ claim: "c", basis: { source_refs: locators.map(locator => ({ source_id: "s", locator })) } }) as unknown as Belief
    expect(checkFixture(yes, AdmissionStatus.Admitted, [belief(["L7", "L9"])], start)).toEqual([])
    expect(checkFixture(yes, AdmissionStatus.Admitted, [belief(["L9"])], start)).toEqual(['"c" does not cite an earlier turn'])
    expect(checkFixture(fixtures.ambiguous!, AdmissionStatus.Admitted, [belief(["L9"])], start)).toEqual([
      "status admitted, expected empty",
      "1 Beliefs, expected 0",
    ])
  })

  test("a run whose task ID is not derived from the submission is refused", async () => {
    const { ingestion } = setUp([])
    const context = simulatedExecution({ taskId: "other", actor: PROVIDER_ACTORS.human, trace: new SimulatedTrace() })
    const result = await ingestion.human.submit(TEACH, context)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })
})

describe("extraction limits of one whole capture", () => {
  // A document of 200 distinct lines, so that each Belief can cite its own line.
  const many = Array.from({ length: MAX_BELIEFS + 1 }, (_, index) => `Fact ${index + 1} holds.`)
  const BIG = { ...DOC, content: `${many.join("\n")}\n` }
  const fact = (line: number) => extracted({ claim: `Fact ${line} holds`, evidence: [{ lines: `L${line}`, quote: `Fact ${line} holds.` }] })
  const facts = (count: number) => Array.from({ length: count }, (_, index) => fact(index + 1))

  test("one call asks for the whole capture with the model's full output allowance under the delivery budget", async () => {
    const requests: { maxOutputTokens: number; content: string }[] = []
    const model = new ScriptedModel([answer(fact(1))])
    const spy: ModelGateway = {
      generate: (request, ctx) => (
        requests.push({ maxOutputTokens: request.maxOutputTokens, content: String((request.messages[0] as any).content) }),
        model.generate(request, ctx)
      ),
    }
    const { ingestion, eventsOf } = setUp(spy)
    admittedOf(await ingestion.text.deliver(BIG))
    expect(requests).toHaveLength(1)
    expect(requests[0]!.maxOutputTokens).toBe(DEFAULT_MAX_OUTPUT_TOKENS)
    expect(requests[0]!.content).toContain(`L${MAX_BELIEFS + 1}| Fact ${MAX_BELIEFS + 1} holds.`)
    const started = (await eventsOf(await ingestion.text.taskIdOf(BIG))).find(({ name }) => name === "run.started")
    expect((started!.data as any).invocation.budget).toEqual({ maxTokens: 500_000, maxModelCalls: 4, timeoutMs: 1_800_000 })
    expect(DEFAULT_INGESTION_BUDGET).toEqual({ maxTokens: 500_000, maxModelCalls: 4, timeoutMs: 1_800_000 })
  })

  test("an extraction that reaches the Belief limit is admitted whole and recorded as saturated", async () => {
    const { core, ingestion, eventsOf } = setUp([answer(...facts(MAX_BELIEFS))])
    const result = admittedOf(await ingestion.text.deliver(BIG))
    expect(result.commit.changes).toHaveLength(MAX_BELIEFS)
    expect((await core.snapshot()).heads).toHaveLength(MAX_BELIEFS)
    const events = await eventsOf(await ingestion.text.taskIdOf(BIG))
    expect(operationsIn(events)).toEqual(["lifecycle.find_commit", "model.generate", "ingestion.extraction_limit", "lifecycle.commit"])
    expect(JSON.stringify(events)).toContain("are not a complete description of it")
  })

  test("an extraction below the limit has no saturation warning", async () => {
    const { ingestion, eventsOf } = setUp([answer(...facts(MAX_BELIEFS - 1))])
    admittedOf(await ingestion.text.deliver(BIG))
    expect(operationsIn(await eventsOf(await ingestion.text.taskIdOf(BIG)))).not.toContain("ingestion.extraction_limit")
  })

  test("an answer over the Belief or evidence limit fails the schema, gets one repair, and then fails without writing", async () => {
    const tooMany = answer(...facts(MAX_BELIEFS + 1))
    const refs = (count: number) => extracted({ evidence: Array.from({ length: count }, () => ({ lines: "L1", quote: "Fact 1 holds." })) })
    const { core, ingestion } = setUp([tooMany, answer(refs(MAX_EVIDENCE + 1))])
    const result = await ingestion.text.deliver(BIG)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect((await core.snapshot()).watermark).toBe(0)
    const accepted = setUp([answer(extracted({ claim: "Fact 1 holds", evidence: refs(MAX_EVIDENCE).evidence }))])
    expect(admittedOf(await accepted.ingestion.text.deliver(BIG)).commit.changes).toHaveLength(1)
  })

  test("a cut-off answer fails as truncated with no repair and no write", async () => {
    const { core, ingestion, eventsOf } = setUp([{ error: OperationErrorCode.TruncatedOutput }])
    const result = await ingestion.text.deliver(BIG)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.TruncatedOutput } })
    expect(operationsIn(await eventsOf(await ingestion.text.taskIdOf(BIG)))).toEqual(["lifecycle.find_commit", "model.generate"])
    expect((await core.snapshot()).watermark).toBe(0)
  })
})

describe("grounding check", () => {
  const lines = linesOf('+export function f() {\n+  return g({\n+    a: 1,\n+  })\n+}\n')
  const rules = lines.map(() => ({ citable: true, marker: "+" }))
  const problemsOf = (lines_: string, quote: string) =>
    findGroundingProblems({ beliefs: [extracted({ evidence: [{ lines: lines_, quote }] }) as any] }, lines, rules)
  const plain = (cited: string, quote: string) => isQuoted(quote, linesOf(cited).map(text => ({ text })))

  test("counts lines as Lifecycle does", () => {
    expect(linesOf("a\nb\n")).toEqual(["a", "b"])
    expect(linesOf("a\nb")).toEqual(["a", "b"])
    expect(linesOf("")).toEqual([])
  })

  test("accepts an exact quote, a quote with or without the diff markers, and a quote that starts inside a line", () => {
    expect(problemsOf("L3", "a: 1,")).toEqual([])
    expect(problemsOf("L1-L2", "export function f() {\n  return g({")).toEqual([])
    expect(problemsOf("L1-L2", "+export function f() {\n+  return g({")).toEqual([])
    expect(problemsOf("L1-L2", "f() { return g({")).toEqual([])
    expect(problemsOf("L1-L3", "+export function f() {\n  return g({\n+    a: 1")).toEqual([])
  })

  test.each([
    ["L6", "}", "only 5 lines"],
    ["L2", "a: 1,", "not one contiguous excerpt"],
    ["L1-L2", "return g({\nexport function f() {", "not one contiguous excerpt"],
    ["L1-L3", "export function f() {\na: 1,", "not one contiguous excerpt"],
    ["line 2", "return g({", "must be L<n>"],
  ])("rejects %s quoting %j", (locator, quote, problem) => {
    expect(problemsOf(locator, quote).join()).toContain(problem)
  })

  test("a quote cannot skip a negation, a condition or an exception", () => {
    expect(plain("Large exports are not compressed.\n", "Large exports are\ncompressed.")).toBe(false)
    expect(plain("Large exports are not compressed.\n", "Large exports are not\ncompressed.")).toBe(true)
    expect(plain("Exports are compressed\nunless they are small.\n", "Exports are compressed unless they are small.")).toBe(true)
    expect(plain("Exports are compressed\nunless they are small.\n", "Exports are\nsmall.")).toBe(false)
    expect(plain("Members may export\nexcept guests.\n", "Members may export guests.")).toBe(false)
  })

  test("only a marker at the start of a line may be left out, so operators stay", () => {
    const diff = linesOf("@@ -1,2 +1,2 @@\n-  total = a + b\n+  total = a - b\n")
    const cited = (from: number, to: number) =>
      diff.slice(from - 1, to).map((text, at) => ({ text, marker: diffLineRules(diff)[from - 1 + at]!.marker }))
    expect(isQuoted("total = a - b", cited(3, 3))).toBe(true)
    expect(isQuoted("+ total = a - b", cited(3, 3))).toBe(true)
    expect(isQuoted("total = a b", cited(3, 3))).toBe(false)
    expect(isQuoted("total = a + b", cited(3, 3))).toBe(false)
    expect(isQuoted("total = a + b\ntotal = a - b", cited(2, 3))).toBe(true)
    // Without a marker rule nothing is left out: the "+" of a text line is content.
    expect(plain("+1 for this\n", "1 for this")).toBe(true)
    expect(plain("+1 for this\nand that\n", "1 for this and that")).toBe(true)
    expect(plain("x\n+1 for this\n", "x 1 for this")).toBe(false)
  })

  test("a diff has markers only inside its hunks, counted by the hunk header", () => {
    const diff = linesOf(
      "diff --git a/q.sql b/q.sql\n--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,1 @@\n--- old comment\n context\n\\ No newline at end of file\n",
    )
    expect(diffLineRules(diff).map(({ marker }) => marker ?? null)).toEqual([null, null, null, null, "-", " ", null])
  })

  test("in a diff a quote may follow the code before or after the change, but not mix them or skip unchanged lines", () => {
    const diff = linesOf("@@ -1,3 +1,3 @@\n def run(\n-    entity = Entity(\n+    entity = entity or Entity(\n         user=1,\n")
    const problemsOf = (quote: string) => findGroundingProblems({ beliefs: [extracted({ evidence: [{ lines: "L2-L5", quote }] }) as any] }, diff, diffLineRules(diff))
    expect(problemsOf("def run( entity = entity or Entity( user=1,")).toEqual([])
    expect(problemsOf("def run( entity = Entity( user=1,")).toEqual([])
    expect(problemsOf("entity = Entity( entity = entity or Entity(")).toEqual([])
    expect(problemsOf("def run( user=1,")).toHaveLength(1)
    expect(problemsOf("entity = entity or Entity( entity = Entity(")).toHaveLength(1)
  })

  test("a quote that joins code across a hunk header is told to cite each hunk separately", () => {
    const diff = linesOf("@@ -1,1 +1,1 @@\n call(\n@@ -9,1 +9,1 @@\n   dataset_id,\n")
    const quote = "call( dataset_id,"
    const problems = findGroundingProblems({ beliefs: [extracted({ evidence: [{ lines: "L2-L4", quote }] }) as any] }, diff, diffLineRules(diff))
    expect(problems).toEqual([
      "Belief 1, evidence L2-L4: the quote is not one contiguous excerpt of those lines; L3 starts another hunk, so the lines on either side of it are separate passages that need separate evidence entries",
    ])
  })

  test("a range that covers a line that may not be cited is a problem", () => {
    const problems = findGroundingProblems(
      { beliefs: [extracted({ evidence: [{ lines: "L1-L2", quote: "a b" }] }) as any] },
      ["a", "b"],
      [{ citable: false }, { citable: true }],
    )
    expect(problems.join()).toContain("may not be cited")
  })
})
