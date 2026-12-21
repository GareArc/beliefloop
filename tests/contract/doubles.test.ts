import { expect, test } from "bun:test"
import { z } from "zod"
import {
  ActorKind,
  AdmissionStatus,
  type CallScope,
  type EmbeddingModel,
  type JsonValue,
  ModelPurpose,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  type SearchQueryInput,
  SeedStatus,
  TraceEventName,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution, traceReads } from "../doubles/execution"
import { ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel, SimulatedEmbedding } from "../doubles/model"
import { as, batch } from "./examples"

const execution = (trace: SimulatedTrace, options: Partial<Parameters<typeof simulatedExecution>[0]> = {}) =>
  simulatedExecution({ taskId: "task-1", ...as(ActorKind.Investigator), trace, ...options })
const request = { instructions: "Simulated", messages: [], tools: [], output: z.string(), maxOutputTokens: 100 }
const spending = (totalTokens: number) => ({
  inputTokens: totalTokens,
  cachedInputTokens: null,
  outputTokens: 0,
  reasoningTokens: null,
  totalTokens,
})

test("a call may pass the token limit, its real usage is recorded, and the next call does not start", async () => {
  const trace = new SimulatedTrace()
  const context = execution(trace, { budget: { maxTokens: 100 } })
  const model = new ScriptedModel([60, 90].map(tokens => ({ output: "ok", usage: spending(tokens) })))
  for (const left of [40, 0]) {
    await model.generate(request, context)
    expect(context.allowance.remaining().tokens).toBe(left)
  }
  await expect(model.generate(request, context)).rejects.toMatchObject({ code: OperationErrorCode.BudgetExhausted })
  expect(context.allowance.remaining().modelCalls).toBe(5)
  expect(trace.events.at(-1)).toMatchObject({ data: { model: { usage: { totalTokens: 90 } } } })
})

test("a call without reported usage stays unknown and still counts as a call", async () => {
  const trace = new SimulatedTrace()
  const context = execution(trace)
  await new ScriptedModel([{ output: "ok" }]).generate(request, context)
  expect(context.allowance.remaining()).toEqual({ tokens: 15_000, modelCalls: 6 })
  expect(trace.events.at(-1)).toMatchObject({
    name: TraceEventName.CallEnded,
    data: { model: { model: "simulated/scripted", usage: null } },
  })
})

test("a model call starts with the purpose that its caller stated, and only with that", async () => {
  const trace = new SimulatedTrace()
  const context = execution(trace)
  const model = new ScriptedModel([{ output: "ok" }, { output: "ok" }])
  await model.generate({ ...request, purpose: ModelPurpose.Planning }, context)
  await model.generate(request, context)
  const started = trace.events.filter(({ name }) => name === TraceEventName.CallStarted)
  const call = { model: "simulated/scripted", profile: "scripted", attempt: 1 }
  expect(started.map(({ data }) => data)).toMatchObject([
    { model: { ...call, purpose: "planning" } },
    { model: { ...call, purpose: null } },
  ])
})

test("a role's reads always carry the budget and the recorder of its run", async () => {
  const scopes: CallScope[] = []
  class PaidRead extends SimulatedRead {
    override async search(query: SearchQueryInput, scope?: CallScope) {
      scopes.push(scope!)
      return super.search(query)
    }
    override async invoke(_name: string, _input?: JsonValue, scope?: CallScope) {
      scopes.push(scope!)
      return { projection: "p", checkpoint: 0, status: "ready" as const, coverage: "all", limitations: [], hits: [] }
    }
  }
  const context = execution(new SimulatedTrace())
  const reads = traceReads(new PaidRead(new SimulatedCore()), context)
  await reads.search({ text: "publishing" })
  await reads.invoke("cluster", null)
  expect(scopes).toEqual([context, context])

  const embedding: EmbeddingModel = new SimulatedEmbedding()
  const { signal, trace } = context
  // @ts-expect-error A paid call needs a run or the statement that there is none.
  await embedding.embed(["a"])
  // @ts-expect-error A recorded call needs the budget too.
  await embedding.embed(["a"], { signal, trace })
  // @ts-expect-error A signal alone does not say whether a run pays.
  await embedding.embed(["a"], { signal })
  await embedding.embed(["a"], { outsideRun: true, signal })
})

test("two calls cannot both take the last one", () => {
  const { allowance } = execution(new SimulatedTrace(), { budget: { maxModelCalls: 1 } })
  expect([allowance.startCall(), allowance.startCall()]).toEqual([true, false])
})

test("interleaved runs keep their own sequences", async () => {
  const trace = new SimulatedTrace()
  const [first, second] = [execution(trace), execution(trace, { taskId: "task-2" })]
  const start = { callId: "c", operation: "test", input: null }
  for (const { trace: recorder } of [first, second, first]) {
    await recorder.record({ name: TraceEventName.CallStarted, data: start })
  }
  expect(trace.events.map(event => event.sequence)).toEqual([0, 0, 1])
})

test("the first judgment of an operation wins", async () => {
  const trace = new SimulatedTrace()
  const seed = { belief_id: "B-1", revision: 1 }
  const attempt = (number: number, reason: string) =>
    execution(trace, { attempt: number }).trace.recordJudgment(
      { seeds: [seed], minWatermark: 0 },
      { results: [{ seed, status: SeedStatus.Unresolved, reason, outputs: [] }] },
    )
  const first = await attempt(1, "from the first attempt")
  await expect(attempt(2, "from the second attempt")).rejects.toMatchObject({ code: OperationErrorCode.AlreadyDecided })
  expect(await trace.findJudgment("task-1")).toEqual({ status: ReadStatus.Ok, value: first })
})

test.each([OperationErrorCode.Timeout, OperationErrorCode.Cancelled])("a model call reports why it stopped: %s", async code => {
  const signal = AbortSignal.abort(new OperationError(code, "Stopped"))
  const trace = new SimulatedTrace()
  await expect(new ScriptedModel([]).generate(request, execution(trace, { signal }))).rejects.toMatchObject({ code })
})

test("vendor reasoning state stays out of the trace", async () => {
  const trace = new SimulatedTrace()
  const message = { role: "assistant" as const, content: "", toolCalls: [], providerState: "private reasoning" }
  await new ScriptedModel([{ output: "ok" }]).generate({ ...request, messages: [message] }, execution(trace))
  expect(JSON.stringify(trace.events)).not.toContain("private reasoning")
})

test("embeddings are finite, match their declared space and change with it", async () => {
  const texts = ["public by default", "restricted by default"]
  const original = new SimulatedEmbedding()
  const { vectors } = await original.embed(texts)
  for (const vector of vectors) {
    expect(vector).toHaveLength(original.space.dimensions)
    expect(vector.every(Number.isFinite)).toBe(true)
  }
  const other = await new SimulatedEmbedding({ model: "another-word-hash" }).embed(texts)
  expect(other.vectors).not.toEqual(vectors)
})

test("a reply without a claim admits nothing", async () => {
  const core = new SimulatedCore()
  const intake = new ScriptedIntake(core, () => [])
  const author = { kind: ActorKind.Human, id: "ana" }
  const signal = { submissionId: "reply-1", author, turns: [{ speaker: author, text: "Not sure." }] }
  expect(await intake.submit(signal, execution(new SimulatedTrace()))).toEqual({ status: AdmissionStatus.Empty })
  expect((await core.snapshot()).watermark).toBe(0)
})

test("a search hides retired Beliefs unless it asks for them", async () => {
  const core = new SimulatedCore()
  const reads = new SimulatedRead(core)
  const admitted = await core.commit(batch(), as(ActorKind.Provider))
  if (admitted.status !== MutationStatus.Committed) throw new Error(admitted.status)
  const target = admitted.commit.changes[0]!.after
  expect((await reads.search({ text: "publishing" })).hits).toEqual([target])

  const retire = { type: MutationType.Retire, target, reason: "Superseded" }
  const dream = as(ActorKind.Dream)
  await core.commit(batch({ ...dream, operation_id: "op-2", sources: undefined, mutations: [retire] }), dream)
  expect((await reads.search({ text: "publishing" })).hits).toEqual([])
  expect((await reads.search({ text: "publishing", include_retired: true })).hits).toEqual([{ ...target, revision: 2 }])
})
