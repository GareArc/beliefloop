import { createDeepSeek } from "@ai-sdk/deepseek"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import {
  type FinishReason,
  generateText,
  jsonSchema,
  type LanguageModel,
  type ModelMessage as SdkMessage,
  Output,
  streamText,
  type ToolSet,
} from "ai"
import { z } from "zod"
import {
  type RunActor,
  type ExecutionContext,
  type GenerationRequest,
  type GenerationResult,
  hasDuplicates,
  JsonValue,
  type ModelGateway,
  type ModelMessage,
  OperationError,
  OperationErrorCode,
  type TextGateway,
  ToolCall,
} from "../../../contracts"
import type { PaidCallGate } from "../../shared/paid-calls"
import {
  type CallSlots,
  callWithRetries,
  chargedModel,
  type Failure,
  isExplained,
  type ModelCall,
  paidFetch,
  type Reply,
  stopReason,
  throwIfStopped,
} from "./calls"
import { Adapter, type CliProfile, type GenerationBinding, type GenerationProfile, isCli, type ModelSettings, type RemoteGenerationProfile } from "../../modules/models"
import { ModelConfigurationError } from "../../shared/model-configuration"
import type { CliAnswer, CliModels } from "./cli"
import { Finish, type TurnEnd } from "./cli/driver"
import { readAnswer, readToolSchemas, toInstructions, toPrompt, toTextInstructions } from "./cli/envelope"
import { normalizeUsage } from "./usage"

type AssistantMessage = Extract<ModelMessage, { role: "assistant" }>
type Answer<T> = { type: "output"; output: T } | { type: "tool_calls"; message: AssistantMessage }
type SdkModel = Exclude<LanguageModel, string>
type SdkAnswer = Awaited<ReturnType<typeof generateText>>
type SdkAssistantPart = Exclude<Extract<SdkMessage, { role: "assistant" }>["content"], string>[number]
type SdkOptions = NonNullable<SdkMessage["providerOptions"]>

const ProviderOptions = z.record(z.string(), z.record(z.string(), JsonValue))
const ProviderState = z.strictObject({
  reasoning: z.array(
    z.strictObject({ type: z.literal("reasoning"), text: z.string(), providerOptions: ProviderOptions.optional() }),
  ),
  toolOptions: z.record(z.string(), ProviderOptions),
})

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

export type BoundGeneration = GenerationBinding & Pick<Awaited<ReturnType<ModelSettings["generation"]>>, "priceOf">
// How each kind of model answers one kind of request.
type Ways<V> = {
  remote(model: SdkModel, profile: RemoteGenerationProfile, prepared: Prepared): Promise<Reply<V>>
  // The profile is checked by then.
  cli(cli: CliModels, profile: CliProfile, prepared: Prepared): Promise<Reply<V>>
}

// `bound` says what to call and with which key, and is asked again for every physical call. Without `cli` no command-line tool
// answers here.
export function createGenerationGateway(bound: () => Promise<BoundGeneration>, slots: CallSlots, gate: PaidCallGate, cli: CliModels | null = null): ModelGateway & TextGateway {
  // The one way in which a request of either kind becomes physical calls.
  async function call<T, V>(
    operation: string,
    request: GenerationRequest<T>,
    { trace, signal, allowance }: ExecutionContext<RunActor>,
    ways: Ways<V>,
    isRead?: () => boolean,
  ) {
    throwIfStopped(signal)
    // What is wrong with the request or the settings is told before the call waits for a slot.
    prepare(request, (await bound()).profile)
    const next = async (): Promise<ModelCall<V>> => {
      const binding = await bound()
      const { profile, priceOf } = binding
      const prepared = prepare(request, profile)
      const send = binding.apiKey === null ? await admitted(binding.profile, prepared) : () => ways.remote(createModel(binding.profile, binding.apiKey, gate), binding.profile, prepared)
      const call = { operation, provider: profile.provider, model: profile.model, profile: profile.name, input: prepared.input }
      return { ...call, purpose: request.purpose ?? null, send, readUsage: normalizeUsage, isRead, trace, signal, allowance, gate, priceOf }
    }
    // What is wrong with the tool is told before the call costs a place in the budget.
    async function admitted(profile: CliProfile, prepared: Prepared) {
      if (!cli) throw new ModelConfigurationError("No command-line tool can be used here", { profile: profile.name, provider: profile.provider, model: profile.model })
      await cli.admit(profile, signal)
      return () => ways.cli(cli, profile, prepared)
    }
    const { value, charge, trace: ended } = await callWithRetries(slots, signal, next)
    return { value, usage: charge.usage, trace: ended! }
  }

  return {
    async generate<T>(request: GenerationRequest<T>, context: ExecutionContext<RunActor>): Promise<GenerationResult<T>> {
      const { value, ...recorded } = await call("model.generate", request, context, {
        remote: (model, profile, prepared) => ask(model, profile, request, prepared, context.signal),
        cli: (tools, profile, prepared) => askCli(tools, profile, request, prepared, gate, context.signal),
      })
      return { ...value, ...recorded }
    },

    async stream(request, context, onText) {
      let isRead = false
      const tell = (piece: string) => {
        isRead = true
        onText(piece)
      }
      const { maxOutputTokens } = request
      const asked: GenerationRequest<string> = { ...request, tools: [], output: z.string() }
      const { value: text, ...recorded } = await call("model.stream", asked, context, {
        remote: (model, profile, prepared) => write(model, profile, { ...prepared, instructions: request.instructions, maxOutputTokens }, context.signal, tell),
        cli: (tools, profile) => writeCli(tools, profile, request, gate, context.signal, tell),
      }, () => isRead)
      return { text, ...recorded }
    },
  }
}

function createModel(profile: RemoteGenerationProfile, apiKey: string, gate: PaidCallGate): SdkModel {
  const fetch = paidFetch(gate)
  if (profile.adapter === Adapter.DeepSeek) {
    return createDeepSeek({ apiKey, baseURL: profile.baseUrl, fetch })(profile.model)
  }
  const { provider: name, baseUrl: baseURL, model } = profile
  return createOpenAICompatible({ name, apiKey, baseURL, fetch, supportsStructuredOutputs: true, includeUsage: true })(model)
}

type Prepared = { messages: SdkMessage[]; outputSchema: z.core.JSONSchema.JSONSchema; input: JsonValue }

// Everything that can be wrong with a request is found here, before it takes a call or leaves a trace.
function prepare<T>(request: GenerationRequest<T>, profile: GenerationProfile): Prepared {
  const { instructions, messages, tools, maxOutputTokens } = request
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw invalid("maxOutputTokens must be positive")
  if (hasDuplicates(tools, tool => tool.name)) throw invalid("Two tools have the same name")
  if (tools.length > 0 && !profile.tools) {
    throw new OperationError(OperationErrorCode.UnsupportedCapability, `Profile "${profile.name}" has no tool calling`)
  }
  const sdkMessages = toSdkMessages(messages)
  const outputSchema = toJsonSchema(request.output)
  const size = sentSize(request, outputSchema)
  if (size > profile.maxRequestBytes) {
    throw invalid(`The request has ${size} bytes and the profile allows ${profile.maxRequestBytes}`)
  }
  if (isCli(profile)) {
    readToolSchemas(tools)
    // Without a schema of its own, a text is asked for in fewer words than this.
    const asText = Buffer.byteLength(toInstructions(instructions, messages, tools, outputSchema)) + Buffer.byteLength(toPrompt(messages))
    if (asText > profile.maxRequestBytes) throw invalid(`The request has ${asText} bytes and the profile allows ${profile.maxRequestBytes}`)
  }
  const traced = messages.map(message => ({ ...message, providerState: undefined }))
  const input = { instructions, messages: traced, tools, outputSchema, maxOutputTokens }
  return { messages: sdkMessages, outputSchema, input: JSON.parse(JSON.stringify(input)) }
}

// Tool arguments, tool results and the schema are sent as JSON inside a string, so they are escaped a second time.
function sentSize({ instructions, messages, tools }: GenerationRequest<unknown>, outputSchema: object): number {
  const sent = messages.map(message => {
    if (message.role === "tool") return { ...message, content: JSON.stringify(message.content) }
    if (message.role === "user") return message
    return { ...message, toolCalls: message.toolCalls.map(call => ({ ...call, input: JSON.stringify(call.input) })) }
  })
  const schema = JSON.stringify(outputSchema)
  return Buffer.byteLength(JSON.stringify({ instructions, messages: sent, tools, outputSchema: schema }))
}

function toJsonSchema(output: z.ZodType): z.core.JSONSchema.JSONSchema {
  try {
    return z.toJSONSchema(output, { io: "input", target: "draft-7" })
  } catch {
    throw invalid("The output schema cannot be written as JSON Schema")
  }
}

// Vendors require that each tool result answers an earlier call and that no call stays unanswered.
function toSdkMessages(messages: ModelMessage[]): SdkMessage[] {
  if (messages.length === 0) throw invalid("A request needs at least one message")
  const unanswered = new Map<string, string>()
  const converted = messages.map((message): SdkMessage => {
    if (message.role !== "tool") {
      if (unanswered.size > 0) throw invalid("A tool call has no result")
      if (message.role === "user") return message
      for (const { id, name } of message.toolCalls) unanswered.set(id, name)
      return toSdkAssistant(message)
    }
    const toolName = unanswered.get(message.toolCallId)
    if (toolName === undefined) throw invalid("A tool result answers no open tool call")
    unanswered.delete(message.toolCallId)
    const output = { type: "json" as const, value: message.content }
    return { role: "tool", content: [{ type: "tool-result", toolCallId: message.toolCallId, toolName, output }] }
  })
  if (unanswered.size > 0) throw invalid("A tool call has no result")
  return converted
}

function toSdkAssistant({ content, toolCalls, providerState }: AssistantMessage): SdkMessage {
  const state = ProviderState.safeParse(providerState ?? { reasoning: [], toolOptions: {} })
  if (!state.success) throw invalid("providerState was changed or comes from elsewhere")
  const parts: SdkAssistantPart[] = [...state.data.reasoning]
  if (content) parts.push({ type: "text", text: content })
  for (const { id, name, input } of toolCalls) {
    const providerOptions = state.data.toolOptions[id]
    parts.push({ type: "tool-call", toolCallId: id, toolName: name, input, ...(providerOptions && { providerOptions }) })
  }
  return { role: "assistant", content: parts }
}

async function ask<T>(
  model: SdkModel,
  profile: RemoteGenerationProfile,
  { instructions, tools, output, maxOutputTokens }: GenerationRequest<T>,
  { messages, outputSchema }: Prepared,
  abortSignal: AbortSignal,
): Promise<Reply<Answer<T>>> {
  type SdkSchema = Parameters<typeof jsonSchema>[0]
  // Without `execute` the SDK returns the calls instead of running them.
  const sdkTools: ToolSet = Object.fromEntries(
    tools.map(({ name, description, input_schema }) => [
      name,
      { description, inputSchema: jsonSchema(input_schema as SdkSchema) },
    ]),
  )
  const answer = await generateText({
    model,
    instructions,
    messages,
    maxOutputTokens,
    abortSignal,
    maxRetries: 0,
    // Asks for JSON but leaves the parsing to `read`, which keeps the usage and the text of a bad answer.
    output: {
      ...Output.text(),
      responseFormat: Promise.resolve({ type: "json", schema: outputSchema as Awaited<SdkSchema> & object }),
    },
    tools: sdkTools,
    // Strict schemas would forbid the optional fields of our contracts.
    providerOptions: { openaiCompatible: { strictJsonSchema: false } },
    telemetry: { isEnabled: false },
    // DeepSeek warns on every call that it receives the schema as a system message.
    onWarning: () => {},
  })
  const toolCalls = answer.toolCalls.map(({ toolCallId, toolName, input }) => ({ id: toolCallId, name: toolName, input }))
  return {
    output: toTraceJson({ finishReason: answer.rawFinishReason ?? null, content: answer.text, toolCalls }),
    charge: {
      model: chargedModel(profile, answer.response.modelId),
      usage: normalizeUsage(answer.usage.raw),
    },
    ...read(answer, output),
  }
}

async function askCli<T>(cli: CliModels, profile: CliProfile, { instructions, messages, tools, output, maxOutputTokens }: GenerationRequest<T>, { outputSchema }: Prepared, gate: PaidCallGate, signal: AbortSignal): Promise<Reply<Answer<T>>> {
  const turn = { instructions: toInstructions(instructions, messages, tools, outputSchema), prompt: toPrompt(messages), maxOutputTokens, onText: () => {} }
  const answer = await cli.ask(profile, turn, gate, signal)
  return replyOf(answer, profile, signal, ({ text }) => {
    const proposal = readAnswer(text, readToolSchemas(tools))
    if (proposal.type === "output") return readOutput(proposal.output, output)
    const { content, toolCalls } = proposal
    return { value: { type: "tool_calls", message: { role: "assistant", content, toolCalls } } }
  })
}

async function writeCli(cli: CliModels, profile: CliProfile, { instructions, messages, maxOutputTokens }: Omit<GenerationRequest<never>, "tools" | "output">, gate: PaidCallGate, signal: AbortSignal, onText: (piece: string) => void): Promise<Reply<string>> {
  const pass = (piece: string) => {
    // A piece that was still on its way when somebody stopped the call.
    throwIfStopped(signal)
    onText(piece)
  }
  const answer = await cli.ask(profile, { instructions: toTextInstructions(instructions, messages), prompt: toPrompt(messages), maxOutputTokens, onText: pass }, gate, signal)
  return replyOf(answer, profile, signal, ({ text }) => (text.trim() === "" ? malformed("The answer is empty") : { value: text }))
}

// No failure of a tool is worth another try: nobody can tell whether the first one reached the vendor.
function replyOf<V>({ end, model, usage, unbooked }: CliAnswer, profile: CliProfile, signal: AbortSignal, read: (end: TurnEnd) => { value: V } | { failure: Failure }): Reply<V> {
  const told = { charge: { model: chargedModel(profile, model), usage }, unbooked }
  if (signal.aborted) return { ...told, output: null, failure: { error: stopReason(signal), transient: false } }
  if (end instanceof OperationError) return { ...told, output: null, failure: { error: end, transient: false } }
  const { finish, text } = end
  const output = { finishReason: finish, content: text }
  if (finish === Finish.Truncated) return { ...told, output, ...reject(...REJECTED.length!) }
  if (finish === Finish.Refused) return { ...told, output, ...reject(...REJECTED["content-filter"]!) }
  try {
    return { ...told, output, ...read(end) }
  } catch (error) {
    if (!(error instanceof OperationError)) throw error
    return { ...told, output, failure: { error, transient: false } }
  }
}

type Writing = Pick<Prepared, "messages"> & Pick<GenerationRequest<string>, "instructions" | "maxOutputTokens">

// Hands every piece on as it comes. An answer that breaks off keeps nothing here: what was read stays with the reader.
async function write(model: SdkModel, profile: RemoteGenerationProfile, { instructions, messages, maxOutputTokens }: Writing, abortSignal: AbortSignal, onText: (piece: string) => void): Promise<Reply<string>> {
  const { stream } = streamText({
    model,
    instructions,
    messages,
    maxOutputTokens,
    abortSignal,
    maxRetries: 0,
    telemetry: { isEnabled: false },
    onWarning: () => {},
    // The error is a part of the stream. Without this the SDK prints it, and it can hold a prompt.
    onError: () => {},
  })
  let text = ""
  let end = { model: undefined as unknown, usage: undefined as unknown, reason: "other" as FinishReason, rawReason: null as string | null }
  for await (const part of stream) {
    // A piece that was still on its way when somebody stopped the call.
    throwIfStopped(abortSignal)
    if (part.type === "error") {
      if (isExplained(part.error)) throw part.error
      // A connection that was lost, or an error of the provider in the middle of its answer. It can hold anything.
      return { output: null, charge: { model: chargedModel(profile, undefined), usage: null }, ...brokenOff }
    }
    if (part.type === "text-delta" && part.text !== "") {
      text += part.text
      onText(part.text)
    }
    if (part.type === "finish-step") end = { model: part.response.modelId, usage: part.usage.raw, reason: part.finishReason, rawReason: part.rawFinishReason ?? null }
  }
  throwIfStopped(abortSignal)
  return {
    output: toTraceJson({ finishReason: end.rawReason, content: text }),
    charge: { model: chargedModel(profile, end.model), usage: normalizeUsage(end.usage) },
    ...readText(text, end),
  }
}

function readText(text: string, { reason, rawReason }: { reason: FinishReason; rawReason: string | null }): { value: string } | { failure: Failure } {
  const rejected = REJECTED[reason]
  if (rejected) return reject(...rejected, reason === "error")
  if (rawReason === null) return brokenOff
  if (reason !== "stop") return malformed("The answer ended for an unknown reason")
  return text.trim() === "" ? malformed("The answer is empty") : { value: text }
}

// A vendor can send 1e999, which JSON.parse reads as Infinity. Text keeps it visible where JSON has no such number.
function toTraceJson(value: object): JsonValue {
  const readable = (_: string, item: unknown) => (typeof item === "number" && !Number.isFinite(item) ? String(item) : item)
  return JSON.parse(JSON.stringify(value, readable))
}

const REJECTED: Partial<Record<FinishReason, [OperationErrorCode, string]>> = {
  length: [OperationErrorCode.TruncatedOutput, "The answer was cut off"],
  "content-filter": [OperationErrorCode.Refused, "The model or its provider refused to answer"],
  error: [OperationErrorCode.Unavailable, "The provider stopped the answer with an error"],
}
const ANSWERED: ReadonlySet<FinishReason> = new Set(["stop", "tool-calls"])

const reject = (code: OperationErrorCode, message: string, transient = false): { failure: Failure } => ({
  failure: { error: new OperationError(code, message), transient },
})
const malformed = (message: string) => reject(OperationErrorCode.MalformedOutput, message)
const brokenOff = reject(OperationErrorCode.Unavailable, "The answer broke off", true)

function read<T>(answer: SdkAnswer, schema: z.ZodType<T>): { value: Answer<T> } | { failure: Failure } {
  const { finishReason } = answer
  const rejected = REJECTED[finishReason]
  if (rejected) return reject(...rejected, finishReason === "error")
  if (!ANSWERED.has(finishReason)) return malformed("The answer ended for an unknown reason")
  if (answer.toolCalls.length > 0) return readToolCalls(answer)
  if (finishReason === "tool-calls") return malformed("The answer announced tool calls but has none")

  let json: unknown
  try {
    json = JSON.parse(answer.text)
  } catch {
    return malformed("The answer is not JSON")
  }
  return readOutput(json, schema)
}

function readOutput<T>(json: unknown, schema: z.ZodType<T>): { value: Answer<T> } | { failure: Failure } {
  try {
    const parsed = schema.safeParse(json)
    if (!parsed.success) return malformed("The answer does not match the output schema")
    return { value: { type: "output", output: parsed.data } }
  } catch {
    return reject(OperationErrorCode.InvalidInput, "The output schema failed while checking the answer")
  }
}

function readToolCalls(answer: SdkAnswer): { value: Answer<never> } | { failure: Failure } {
  const toolCalls: ToolCall[] = []
  for (const { toolCallId, toolName, input, invalid } of answer.toolCalls) {
    const call = ToolCall.safeParse({ id: toolCallId, name: toolName, input })
    if (invalid || !call.success) return malformed("The answer calls an unknown tool or has unreadable arguments")
    toolCalls.push(call.data)
  }
  if (hasDuplicates(toolCalls, call => call.id)) return malformed("Two tool calls have the same ID")
  const providerState = keepProviderState(answer)
  const message = { role: "assistant" as const, content: answer.text, toolCalls, ...(providerState && { providerState }) }
  return { value: { type: "tool_calls", message } }
}

function keepProviderState({ response }: SdkAnswer): JsonValue | undefined {
  const parts = response.messages.flatMap(({ role, content }) =>
    role === "assistant" && typeof content !== "string" ? content : [],
  )
  const reasoning = parts.filter(part => part.type === "reasoning")
  const toolOptions: Record<string, SdkOptions> = {}
  for (const part of parts) {
    if (part.type === "tool-call" && part.providerOptions) toolOptions[part.toolCallId] = part.providerOptions
  }
  if (reasoning.length === 0 && Object.keys(toolOptions).length === 0) return undefined
  return JSON.parse(JSON.stringify({ reasoning, toolOptions }))
}
