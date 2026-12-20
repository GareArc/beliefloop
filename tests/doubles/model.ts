import {
  type EmbeddingModel,
  type ExecutionContext,
  type GenerationRequest,
  type GenerationResult,
  type ModelGateway,
  type ModelMessage,
  type ModelUsage,
  OperationError,
  OperationErrorCode,
  type ToolCall,
  TraceEventName,
  type VectorSpace,
} from "../../contracts"
import { toJson } from "./execution"

const MODEL = "simulated/scripted"
const CHARACTERS_PER_TOKEN = 4

export type ScriptedStep = { usage?: ModelUsage } & (
  | { output: unknown }
  | { toolCalls: ToolCall[] }
  | { error: OperationErrorCode }
)

// SIMULATED. Plays back the steps a test wrote. It never reasons, so its output is not cognitive evidence.
export class ScriptedModel implements ModelGateway {
  constructor(private readonly steps: ScriptedStep[]) {}

  async generate<T>(request: GenerationRequest<T>, context: ExecutionContext): Promise<GenerationResult<T>> {
    context.signal.throwIfAborted()
    const { instructions, messages } = request
    const input = toJson({ instructions, messages: messages.map(withoutProviderState) })
    const estimate = Math.ceil(JSON.stringify(input).length / CHARACTERS_PER_TOKEN)
    const reservation = context.allowance.reserve(estimate + request.maxOutputTokens)
    if (!reservation) throw new OperationError(OperationErrorCode.BudgetExhausted, "Call does not fit the allowance")

    const step = this.steps.shift()
    if (!step) throw new Error("ScriptedModel has no step left")
    const callId = crypto.randomUUID()
    const usage = step.usage ?? null
    await context.trace.record({ name: TraceEventName.CallStarted, data: { callId, operation: "model.generate", input } })
    reservation.settle(usage)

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
    const parsed = request.output.safeParse(step.output)
    if (!parsed.success) return fail(OperationErrorCode.MalformedOutput)
    return { type: "output", output: parsed.data, usage, trace: await succeed(step.output) }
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
