import { z } from "zod"
import type { ExecutionContext } from "./execution"
import { Id, JsonValue, Text, TraceRef } from "./primitives"
import type { CapabilityDescriptor } from "./read"
import type { TraceRecorder } from "./trace"

const TokenCount = z.int().nonnegative()

// Input includes cache hits and output includes reasoning. A null breakdown means the vendor did not report it.
export const ModelUsage = z
  .strictObject({
    inputTokens: TokenCount,
    cachedInputTokens: TokenCount.nullable(),
    outputTokens: TokenCount,
    reasoningTokens: TokenCount.nullable(),
    totalTokens: TokenCount,
  })
  .refine(usage => usage.totalTokens === usage.inputTokens + usage.outputTokens, {
    path: ["totalTokens"],
    error: "must equal input plus output",
  })
  .refine(usage => (usage.cachedInputTokens ?? 0) <= usage.inputTokens, {
    path: ["cachedInputTokens"],
    error: "must not exceed input",
  })
  .refine(usage => (usage.reasoningTokens ?? 0) <= usage.outputTokens, {
    path: ["reasoningTokens"],
    error: "must not exceed output",
  })
export type ModelUsage = z.infer<typeof ModelUsage>

// USD
const EstimatedCost = z.number().nonnegative()

const pricedUsage = {
  check: (charge: { usage: ModelUsage | null; estimatedCost?: number }) =>
    charge.usage !== null || charge.estimatedCost === undefined,
  params: { path: ["estimatedCost"], error: "must be omitted when usage is unknown" },
}

// Derived from distinct physical calls. Usage is null if any call's total is unknown.
export const RunUsage = z
  .strictObject({
    runId: Id,
    model: Text,
    calls: z.int().positive(),
    usage: ModelUsage.nullable(),
    estimatedCost: EstimatedCost.optional(),
  })
  .refine(pricedUsage.check, pricedUsage.params)
export type RunUsage = z.infer<typeof RunUsage>

// The accounting part of one physical model call. `model` is the provider-qualified name that actually ran.
export const ModelCharge = z
  .strictObject({ model: Text, usage: ModelUsage.nullable(), estimatedCost: EstimatedCost.optional() })
  .refine(pricedUsage.check, pricedUsage.params)
export type ModelCharge = z.infer<typeof ModelCharge>

export const ToolCall = z.strictObject({ id: Id, name: Text, input: JsonValue })
export type ToolCall = z.infer<typeof ToolCall>

// Some vendors reject a tool conversation unless their own reasoning state comes back. `providerState` carries it.
// Roles return it unchanged and never read it. Leave it out of Trace.
export const ModelMessage = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("user"), content: Text }),
  z.strictObject({
    role: z.literal("assistant"),
    content: z.string(),
    toolCalls: z.array(ToolCall),
    providerState: JsonValue.optional(),
  }),
  z.strictObject({ role: z.literal("tool"), toolCallId: Id, content: JsonValue }),
])
export type ModelMessage = z.infer<typeof ModelMessage>

export type GenerationRequest<T> = {
  instructions: string
  messages: ModelMessage[]
  tools: CapabilityDescriptor[]
  output: z.ZodType<T>
  maxOutputTokens: number
}

export type GenerationResult<T> = { trace: TraceRef; usage: ModelUsage | null } & (
  | { type: "output"; output: T }
  | { type: "tool_calls"; message: Extract<ModelMessage, { role: "assistant" }> }
)

// One answer from the profile bound at wiring. The gateway retries transport failures a finite number of times. It takes
// every physical call from the run's allowance and records it. A request above the profile's size limit rejects with
// `invalid_input` and makes no call. `output` is already validated. Refusal, truncation and malformed output reject
// with OperationError, and the role decides whether to repair.
export interface ModelGateway {
  generate<T>(request: GenerationRequest<T>, context: ExecutionContext): Promise<GenerationResult<T>>
}

// Vectors are comparable only when every field matches. `modelRevision` is null if the backend reports none.
export const VectorSpace = z.strictObject({
  backend: Text,
  model: Text,
  modelRevision: Text.nullable(),
  dimensions: z.int().positive(),
  pooling: Text,
  normalized: z.boolean(),
  preprocessing: Text,
})
export type VectorSpace = z.infer<typeof VectorSpace>

export interface EmbeddingModel {
  readonly space: VectorSpace
  // `vectors[i]` embeds `texts[i]`, finite and of `space.dimensions` length.
  // Records its call when given a run's recorder. Index maintenance runs outside a run and has none.
  embed(
    texts: string[],
    options?: { signal?: AbortSignal; trace?: TraceRecorder },
  ): Promise<{ vectors: number[][]; usage: ModelUsage | null }>
}
