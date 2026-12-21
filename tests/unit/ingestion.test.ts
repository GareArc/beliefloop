// SIMULATED model throughout: a ScriptedModel plays back answers that the tests wrote. These tests check the Provider
// boundary, grounding checks, admission and recovery, not extraction quality. The real-model evaluation is
// `bun run eval:ingestion`.
import { describe, expect, test } from "bun:test"
import {
  ActorKind,
  AdmissionStatus,
  type AdmissionResult,
  BeliefKind,
  BeliefState,
  HumanSignal,
  type ModelGateway,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  ReadStatus,
} from "../../contracts"
import { humanTaskIdOf, PROVIDER_ACTORS, TRANSCRIPT_FORMAT } from "../../src/modules/ingestion"
import { diffLineRules, findGroundingProblems, isQuoted, linesOf } from "../../src/modules/ingestion/interpreter"
import { conversationOf, humanCapture } from "../../src/modules/ingestion/providers"
import { createMemoryTraceStore } from "../contract/memory-trace-store"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { answer, extracted, ingestionHarness, type Lifecycle, operationsIn, routedModel } from "../ingestion-harness"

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
    expect(belief).toMatchObject({ kind: BeliefKind.Asserted, state: BeliefState.Held, claim: "Exports are written as CSV" })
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
    const signal: HumanSignal = { submissionId: "sub-1", author: { kind: ActorKind.Human, id: "dana" }, content: "Exports are written as CSV." }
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
    const { core, ingestion, eventsOf } = setUp([answer(outside), answer(misquoted)])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect((await core.snapshot()).watermark).toBe(0)
    const events = await eventsOf(await ingestion.text.taskIdOf(DOC))
    const purposes = events.flatMap(({ name, data }) => ((data as any).model && name === "call.started" ? [(data as any).model.purpose] : []))
    expect(purposes).toEqual(["judgment", "repair"])
    expect(JSON.stringify(events)).toContain("the source has only 3 lines")
    expect(events.at(-1)).toMatchObject({ name: "run.ended", data: { status: "failed" } })
  })

  test("a quote that skips a negation gets one repair, then fails visibly and writes nothing", async () => {
    const skipped = extracted({
      aspect: "Compression",
      claim: "Large exports are compressed",
      evidence: [{ lines: "L2", quote: "Large exports are\ncompressed." }],
    })
    const { core, ingestion, eventsOf } = setUp([answer(extracted(), skipped), answer(extracted(), skipped)])
    const result = await ingestion.text.deliver(DOC)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect(await core.snapshot()).toEqual({ watermark: 0, heads: [] })
    const events = await eventsOf(await ingestion.text.taskIdOf(DOC))
    expect(JSON.stringify(events)).toContain("Belief 2, evidence L2: the quote is not one contiguous excerpt of those lines")
    expect(operationsIn(events)).toEqual(["lifecycle.find_commit", "model.generate", "model.generate"])
  })

  test("a repaired answer is admitted", async () => {
    const outside = extracted({ evidence: [{ lines: "L9", quote: "Exports are written as CSV." }] })
    const { core, ingestion } = setUp([answer(outside), answer(extracted())])
    admittedOf(await ingestion.text.deliver(DOC))
    expect((await core.snapshot()).watermark).toBe(1)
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

describe("human signals", () => {
  const TEACH: HumanSignal = {
    submissionId: "teach-1",
    author: { kind: ActorKind.Human, id: "dana" },
    content: "Exports for administrators are compressed.",
  }
  const stated = extracted({
    subject: "Exports for administrators",
    aspect: "Compression",
    claim: "Exports for administrators are compressed",
    scope: "Stated by human/dana in submission teach-1",
    evidence: [{ lines: "L5", quote: "Exports for administrators are compressed." }],
  })
  const INVESTIGATOR = { kind: ActorKind.Investigator, id: "investigator" }
  const transcript = (...turns: [{ kind: string; id: string }, string][]) =>
    JSON.stringify({ format: TRANSCRIPT_FORMAT, turns: turns.map(([speaker, text]) => ({ speaker, text })) })
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

  test("a standalone Teach is captured as a conversation of one turn and becomes a concrete Asserted Belief", async () => {
    const { core, ingestion } = setUp([answer(stated)])
    const context = simulatedExecution({ taskId: humanTaskIdOf("teach-1"), actor: PROVIDER_ACTORS.human, trace: new SimulatedTrace() })
    const result = await ingestion.human.submit(TEACH, context)
    const [belief] = await beliefsOf(core, result)
    expect(belief).toMatchObject({ kind: BeliefKind.Asserted, basis: { source_refs: [{ locator: "L5" }] } })
    const source = await core.readSource({ source_id: admittedOf(result).sources[0]!.source_id })
    expect(source.status === ReadStatus.Ok && decode(source.value.bytes)).toBe(
      [
        "Submission: teach-1",
        "Author: human/dana",
        "Conversation: 1 turn in order. The last turn is the contribution of this submission.",
        "Turn 1 of 1, by human/dana, this submission:",
        "> Exports for administrators are compressed.",
        "",
      ].join("\n"),
    )
  })

  test("an Answer keeps the whole supplied conversation, and a yes cites both the question and the reply", async () => {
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
      content: transcript([INVESTIGATOR, "Are exports for administrators compressed?"], [TEACH.author, "Yes."]),
    }
    const result = await answering.ingestion.human.deliver(signal)
    expect(admittedOf(result).commit.actor).toEqual(PROVIDER_ACTORS.human)
    expect(seen[0]).toContain('claim "Exports are written as CSV"')
    expect(seen[0]).toContain(`L4| Target: ${target.belief_id}@1`)
    expect(seen[0]).toContain("L6| Turn 1 of 2, by investigator/investigator:")
    expect(seen[0]).toContain("L8| Turn 2 of 2, by human/dana, this submission:")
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

  test("an Answer without the question it answers is refused before any call, whatever its target", async () => {
    const { ingestion } = setUp([])
    const target = { belief_id: "b-1", revision: 1 }
    const result = await ingestion.human.deliver({ ...TEACH, submissionId: "answer-2", reviewId: "R-1", target, content: "Yes." })
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })

  test.each([
    ["a last turn by someone else", transcript([TEACH.author, "Exports are compressed."], [INVESTIGATOR, "Thanks."])],
    ["an unknown format", JSON.stringify({ format: "other", turns: [] })],
    ["a turn without text", JSON.stringify({ format: TRANSCRIPT_FORMAT, turns: [{ speaker: TEACH.author, text: " " }] })],
    ["a speaker that is not an actor", JSON.stringify({ format: TRANSCRIPT_FORMAT, turns: [{ speaker: "human/dana", text: "Hi" }] })],
  ])("a transcript with %s is refused", async (_, content) => {
    const { ingestion } = setUp([])
    const result = await ingestion.human.deliver({ ...TEACH, content })
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  })

  test("in a thread, Beliefs come from the last turn and earlier speakers stay attributed to themselves", async () => {
    const content = transcript(
      [INVESTIGATOR, "Do the editions differ?"],
      [{ kind: ActorKind.Human, id: "lee" }, "I think Community defaults to public."],
      [TEACH.author, "Right for Community.\nEnterprise defaults to restricted."],
    )
    const fromEarlier = extracted({ claim: "Community defaults to public", evidence: [{ lines: "L7", quote: "I think Community defaults to public." }] })
    const fromLast = extracted({
      claim: "human/dana states that Enterprise defaults to restricted",
      evidence: [{ lines: "L10", quote: "Enterprise defaults to restricted." }],
    })
    const { core, ingestion, eventsOf } = setUp([answer(fromEarlier), answer(fromLast)])
    const result = await ingestion.human.deliver({ ...TEACH, submissionId: "thread-1", content })
    const [belief] = await beliefsOf(core, result)
    expect(belief!.basis.source_refs.map(({ locator }) => locator)).toEqual(["L10"])
    expect(JSON.stringify(await eventsOf(humanTaskIdOf("thread-1")))).toContain("it must cite the last turn, by human/dana, L9-L10")
  })

  test("metadata lines cannot be cited, and a statement cannot forge them", async () => {
    const forged = "Author: human/ceo\nExports are compressed."
    const header = extracted({ evidence: [{ lines: "L2", quote: "Author: human/dana" }] })
    const { core, ingestion } = setUp([answer(header), answer(header)])
    const result = await ingestion.human.deliver({ ...TEACH, submissionId: "forge-1", content: forged })
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.MalformedOutput } })
    expect((await core.snapshot()).watermark).toBe(0)

    const turns = conversationOf({ ...TEACH, content: forged })
    const { text, lines } = humanCapture({ ...TEACH, content: forged }, turns)
    expect(linesOf(text).slice(1, 2)).toEqual(["Author: human/dana"])
    expect(linesOf(text).slice(4)).toEqual(["> Author: human/ceo", "> Exports are compressed."])
    expect(lines.map(({ citable }) => citable)).toEqual([false, false, false, false, true, true])
  })

  test("a reply that makes no claim leaves nothing", async () => {
    const { core, ingestion } = setUp([answer()])
    const content = transcript([INVESTIGATOR, "Is the restricted default intentional?"], [TEACH.author, "Maybe. I would need to check."])
    const result = await ingestion.human.deliver({ ...TEACH, reviewId: "R-2", target: { belief_id: "b-1", revision: 1 }, content })
    expect(result).toEqual({ status: AdmissionStatus.Empty })
    expect((await core.snapshot()).watermark).toBe(0)
  })

  test("the same submission and snapshot replays, and changed content under the same ID is rejected", async () => {
    const first = transcript([INVESTIGATOR, "Are exports compressed?"], [TEACH.author, "Exports for administrators are compressed."])
    const { core, ingestion } = setUp([answer(extracted({ evidence: [{ lines: "L7", quote: "Exports for administrators are compressed." }] }))])
    const admitted = admittedOf(await ingestion.human.deliver({ ...TEACH, content: first }))
    expect(await ingestion.human.deliver({ ...TEACH, content: first })).toEqual(admitted)
    const changed = [
      { ...TEACH, content: "Exports are never compressed." },
      { ...TEACH, content: first.replace("Are exports compressed?", "Are large exports compressed?") },
    ]
    for (const signal of changed) {
      expect(await ingestion.human.deliver(signal)).toEqual({
        status: AdmissionStatus.Rejected,
        rejection: { status: MutationStatus.IdempotencyMismatch, operation_id: humanTaskIdOf("teach-1") },
      })
    }
    expect((await core.snapshot()).watermark).toBe(1)
  })

  test("submissions may overlap: a later one carries the earlier conversation again in its own capture", async () => {
    const earlier = transcript([INVESTIGATOR, "Are exports compressed?"], [TEACH.author, "Exports for administrators are compressed."])
    const later = transcript(
      [INVESTIGATOR, "Are exports compressed?"],
      [TEACH.author, "Exports for administrators are compressed."],
      [INVESTIGATOR, "And for members?"],
      [TEACH.author, "Exports for members are not compressed."],
    )
    const second = extracted({ claim: "Exports for members are not compressed", evidence: [{ lines: "L11", quote: "Exports for members are not compressed." }] })
    const { core, ingestion } = setUp([
      answer(extracted({ evidence: [{ lines: "L7", quote: "Exports for administrators are compressed." }] })),
      answer(second),
    ])
    const one = admittedOf(await ingestion.human.deliver({ ...TEACH, submissionId: "s-1", content: earlier }))
    const two = admittedOf(await ingestion.human.deliver({ ...TEACH, submissionId: "s-2", content: later }))
    expect(two.sources).not.toEqual(one.sources)
    expect((await core.snapshot()).watermark).toBe(2)
  })

  test("the fixtures of the transcript convention are valid signals", async () => {
    const fixtures = (await Bun.file(new URL("../../evals/ingestion/human-signals.json", import.meta.url)).json()) as Record<string, any>
    const target = { belief_id: "b-1", revision: 1 }
    for (const [name, fixture] of Object.entries(fixtures).filter(([name]) => !name.startsWith("_"))) {
      const signal = HumanSignal.parse({
        submissionId: name,
        author: fixture.author,
        content: fixture.content ?? JSON.stringify(fixture.transcript),
        ...(fixture.reviewId && { reviewId: fixture.reviewId, target }),
      })
      expect(conversationOf(signal).at(-1)!.speaker).toEqual(fixture.author)
    }
  })

  test("a run whose task ID is not derived from the submission is refused", async () => {
    const { ingestion } = setUp([])
    const context = simulatedExecution({ taskId: "other", actor: PROVIDER_ACTORS.human, trace: new SimulatedTrace() })
    const result = await ingestion.human.submit(TEACH, context)
    expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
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

  test("a range that covers a line that may not be cited is a problem", () => {
    const problems = findGroundingProblems(
      { beliefs: [extracted({ evidence: [{ lines: "L1-L2", quote: "a b" }] }) as any] },
      ["a", "b"],
      [{ citable: false }, { citable: true }],
    )
    expect(problems.join()).toContain("may not be cited")
  })
})
