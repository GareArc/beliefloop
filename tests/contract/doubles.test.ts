import { expect, test } from "bun:test"
import { z } from "zod"
import {
  ActorKind,
  AdmissionStatus,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  TraceEventName,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { RecordingReviewDesk, ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel, SimulatedEmbedding } from "../doubles/model"
import { authorization, batch } from "./examples"

const READER = authorization(ActorKind.Investigator)
const execution = (trace: SimulatedTrace, taskId = "task-1") =>
  simulatedExecution({ taskId, authorization: READER, trace })
const request = { instructions: "Simulated", messages: [], tools: [], output: z.string(), maxOutputTokens: 100 }

test("an unmetered model call stays charged in full and records unknown usage", async () => {
  const trace = new SimulatedTrace()
  const context = execution(trace)
  await new ScriptedModel([{ output: "ok" }]).generate(request, context)
  expect(context.allowance.remaining().modelCalls).toBe(6)
  expect(context.allowance.remaining().tokens).toBeLessThan(15_000 - request.maxOutputTokens)
  expect(trace.events.at(-1)).toMatchObject({
    name: TraceEventName.CallEnded,
    data: { model: { model: "simulated/scripted", usage: null } },
  })
})

test("two calls cannot both take the last allowance", () => {
  const { allowance } = simulatedExecution({
    taskId: "task-1",
    authorization: authorization(ActorKind.Investigator),
    trace: new SimulatedTrace(),
    budget: { maxTokens: 100 },
  })
  expect(allowance.reserve(60)).not.toBeNull()
  expect(allowance.reserve(60)).toBeNull()
})

test("interleaved runs keep their own sequences", async () => {
  const trace = new SimulatedTrace()
  const [first, second] = [execution(trace, "task-1"), execution(trace, "task-2")]
  const start = { callId: "c", operation: "test", input: null }
  for (const { trace: recorder } of [first, second, first]) {
    await recorder.record({ name: TraceEventName.CallStarted, data: start })
  }
  expect(trace.events.map(event => event.sequence)).toEqual([0, 0, 1])
})

test("the first judgment of an operation wins", async () => {
  const trace = new SimulatedTrace()
  const attempt = (number: number, unknown: string) => {
    const context = simulatedExecution({ taskId: "task-1", authorization: READER, trace, attempt: number })
    const judgment = { operationId: "task-1", mutations: [], reviews: [], outputs: [] }
    const data = { judgment, seeds: [], reads: [], unknowns: [unknown] }
    return context.trace.record({ name: TraceEventName.JudgmentRecorded, data })
  }
  const first = await attempt(1, "from the first attempt")
  await expect(attempt(2, "from the second attempt")).rejects.toMatchObject({ code: OperationErrorCode.AlreadyDecided })
  expect(await trace.findJudgment("task-1", READER)).toMatchObject({
    trace: first,
    recorded: { unknowns: ["from the first attempt"] },
  })
})

test.each([OperationErrorCode.Timeout, OperationErrorCode.Cancelled])("a model call reports why it stopped: %s", async code => {
  const signal = AbortSignal.abort(new OperationError(code, "Stopped"))
  const trace = new SimulatedTrace()
  const context = simulatedExecution({ taskId: "task-1", authorization: READER, trace, signal })
  await expect(new ScriptedModel([]).generate(request, context)).rejects.toMatchObject({ code })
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
  const intake = new ScriptedIntake(core, ["demo-team"], () => [])
  const signal = { submissionId: "reply-1", author: { kind: ActorKind.Human, id: "ana" }, content: "Not sure." }
  expect(await intake.submit(signal, execution(new SimulatedTrace()))).toEqual({ status: AdmissionStatus.Empty })
  expect((await core.snapshot("demo")).watermark).toBe(0)
})

test("a Review is hidden from readers who cannot read its target", async () => {
  const core = new SimulatedCore()
  const result = await core.commit(batch(), authorization(ActorKind.Provider))
  if (result.status !== MutationStatus.Committed) throw new Error(result.status)
  const { commit } = result
  const desk = new RecordingReviewDesk(core)
  const intent = { target: { mutationIndex: 0 }, question: "Intended?", reason: "It differs", delivery: "board" as const }
  const publication = { operationId: "op-1", judgment: { runId: "run-1", sequence: 0 }, reviews: [intent], commit }
  const [review] = await desk.publish(publication, authorization(ActorKind.Investigator))

  const outsider = authorization(ActorKind.Human, { accessLabels: [] })
  expect((await desk.get(review!.id, outsider)).status).toBe(ReadStatus.Forbidden)
  expect(await desk.findByOperation("op-1", outsider)).toEqual([])
  expect(await desk.findByOperation("op-1", authorization(ActorKind.Human))).toEqual([review!])
})
