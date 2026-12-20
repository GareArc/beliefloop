import { expect, test } from "bun:test"
import { z } from "zod"
import { ActorKind, AdmissionStatus, MutationStatus, ReadStatus, TraceEventName } from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { RecordingReviewDesk, ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel, SimulatedEmbedding } from "../doubles/model"
import { authorization, batch } from "./examples"

const execution = (trace: SimulatedTrace, taskId = "task-1") =>
  simulatedExecution({ taskId, authorization: authorization(ActorKind.Investigator), trace })
const request = { instructions: "Simulated", messages: [], tools: [], output: z.string(), maxOutputTokens: 100 }

test("an unmetered model call stays charged in full and records unknown usage", async () => {
  const trace = new SimulatedTrace()
  const context = execution(trace)
  await new ScriptedModel([{ output: "ok" }]).generate(request, context)
  expect(context.allowance.remaining()).toEqual({ tokens: 14_900, modelCalls: 6 })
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
  const intake = new ScriptedIntake(core, "demo-team", () => [])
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
})
