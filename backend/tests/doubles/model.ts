import {
  type RunActor,
  type EmbeddingModel,
  type ExecutionContext,
  type GenerationRequest,
  type GenerationResult,
  type ModelGateway,
  type ModelMessage,
  type ModelUsage,
  OperationError,
  OperationErrorCode,
  type TextGateway,
  type TextRequest,
  type TextResult,
  type ToolCall,
  TraceEventName,
  type VectorSpace,
} from "@beliefloop/contracts"
import { toJson } from "./execution"

const MODEL = "simulated/scripted"
const PROFILE = "scripted"

export type ScriptedStep = { usage?: ModelUsage } & (
  // A function may answer from the messages, so that a script can refer to what the run really read.
  | { output: unknown | ((messages: ModelMessage[]) => unknown) }
  | { toolCalls: ToolCall[] }
  | { error: OperationErrorCode }
)

// SIMULATED. Plays back the steps a test wrote. It never reasons, so its output is not cognitive evidence.
export class ScriptedModel implements ModelGateway {
  constructor(private readonly steps: ScriptedStep[]) {}

  async generate<T>(request: GenerationRequest<T>, context: ExecutionContext<RunActor>): Promise<GenerationResult<T>> {
    context.signal.throwIfAborted()
    const { instructions, messages, purpose = null } = request
    const input = toJson({ instructions, messages: messages.map(withoutProviderState) })
    if (!context.allowance.startCall()) {
      throw new OperationError(OperationErrorCode.BudgetExhausted, "The allowance is used up")
    }

    const step = this.steps.shift()
    if (!step) throw new Error("ScriptedModel has no step left")
    const callId = crypto.randomUUID()
    const usage = step.usage ?? null
    const model = { model: MODEL, profile: PROFILE, attempt: 1, purpose }
    await context.trace.record({
      name: TraceEventName.CallStarted,
      data: { callId, operation: "model.generate", input, model },
    })
    context.allowance.recordUsage(usage)

    const charge = { model: MODEL, usage }
    const fail = async (code: OperationErrorCode): Promise<never> => {
      const error = new OperationError(code, `Simulated ${code}`)
      const data = { callId, output: null, failure: error.toFailure(), model: charge }
      await context.trace.record({ name: TraceEventName.CallEnded, data })
      throw error
    }
    const succeed = (output: unknown) =>
      context.trace.record({
        name: TraceEventName.CallEnded,
        data: { callId, output: toJson(output), failure: null, model: charge },
      })

    if ("error" in step) return fail(step.error)
    if ("toolCalls" in step) {
      const message = { role: "assistant" as const, content: "", toolCalls: step.toolCalls }
      return { type: "tool_calls", message, usage, trace: await succeed(message) }
    }
    const output = typeof step.output === "function" ? step.output(messages) : step.output
    const parsed = request.output.safeParse(output)
    if (!parsed.success) return fail(OperationErrorCode.MalformedOutput)
    return { type: "output", output: parsed.data, usage, trace: await succeed(output) }
  }
}

// SIMULATED. Also writes one answer, piece by piece. What `answer` does between its pieces decides when the next one comes, and
// whatever it throws is the failure of the call.
export class ScriptedWriter extends ScriptedModel implements TextGateway {
  readonly asked: TextRequest[] = []

  constructor(steps: ScriptedStep[], private readonly answer: (request: TextRequest) => AsyncIterable<string>) {
    super(steps)
  }

  async stream(request: TextRequest, context: ExecutionContext, onText: (piece: string) => void): Promise<TextResult> {
    this.asked.push(request)
    if (!context.allowance.startCall()) throw new OperationError(OperationErrorCode.BudgetExhausted, "The allowance is used up")
    const callId = crypto.randomUUID()
    const model = { model: MODEL, profile: PROFILE, attempt: 1, purpose: null }
    await context.trace.record({ name: TraceEventName.CallStarted, data: { callId, operation: "model.stream", input: toJson(request), model } })
    let text = ""
    for await (const piece of this.answer(request)) {
      context.signal.throwIfAborted()
      text += piece
      onText(piece)
    }
    const trace = await context.trace.record({ name: TraceEventName.CallEnded, data: { callId, output: text, failure: null, model: { model: MODEL, usage: null } } })
    return { text, usage: null, trace }
  }
}

function withoutProviderState(message: ModelMessage): ModelMessage {
  return message.role === "assistant" ? { ...message, providerState: undefined } : message
}

// SIMULATED. Hashes words into buckets. Equal words give equal vectors; meaning is not represented.
export class SimulatedEmbedding implements EmbeddingModel {
  readonly space: VectorSpace

  constructor(overrides: Partial<VectorSpace> = {}) {
    this.space = {
      backend: "simulated",
      model: "word-hash",
      modelRevision: "1",
      dimensions: 32,
      pooling: "sum",
      normalized: true,
      preprocessing: "none",
      ...overrides,
    }
  }

  async embed(texts: string[]) {
    return { vectors: texts.map(text => this.vector(text)), usage: null }
  }

  private vector(text: string): number[] {
    const buckets = new Array<number>(this.space.dimensions).fill(0)
    for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      const bucket = Bun.hash.crc32(`${this.space.model} ${word}`) % this.space.dimensions
      buckets[bucket]! += 1
    }
    const length = Math.hypot(...buckets)
    return buckets.map(value => value / length)
  }
}
