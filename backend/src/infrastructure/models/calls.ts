import { APICallError, InvalidResponseDataError, JSONParseError, TypeValidationError } from "ai"
import { z } from "zod"
import {
  type JsonValue,
  type ModelAttempt,
  type ModelCharge,
  OperationError,
  OperationErrorCode,
  type RunScope,
  Text,
  TraceEventName,
  type TraceRef,
} from "@beliefloop/contracts"
import { estimateCost, type ModelPrice } from "../../modules/models"
import { ModelConfigurationError } from "../../shared/model-configuration"
import type { PaidCallGate } from "../../shared/paid-calls"

const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 500
const MAX_RETRY_DELAY_MS = 5_000
const HTTP_OK = 200

// `transient` means that the same request may work a moment later, or after the wait that the provider asked for.
export type Failure = { error: OperationError; transient: boolean; retryAfterMs?: number }

// What a vendor says about one call. The cost is left out unless the vendor names it.
export type ReportedUsage = Pick<ModelCharge, "usage" | "reportedCost">

// What one physical call brought back. A rejected answer keeps its output and its charge.
export type Reply<T> = { output: JsonValue; charge: ModelCharge } & ({ value: T } | { failure: Failure })

export type ModelCall<T> = Pick<ModelAttempt, "model" | "profile" | "purpose"> & {
  operation: string
  // Says whose `model` it is. Both together name the model in usage.
  provider: string
  gate: PaidCallGate
  input: JsonValue
  send: () => Promise<Reply<T>>
  // Reads the `usage` field of an answer that the SDK rejected.
  readUsage: (vendorUsage: unknown) => ReportedUsage
  // Whether somebody has read a part of the answer already. Then no other attempt may follow.
  isRead?: () => boolean
  // The price of the model that answered, as it is when the call starts. Left out if nobody can know one.
  priceOf?: (model: string) => ModelPrice | null
} & Partial<RunScope>

export type Completed<T> = { value: T; charge: ModelCharge; trace?: TraceRef }

// A name that breaks the rule for Text would cost the whole event, so check it before recording. Padding is refused
// because it makes two different names look equal.
export const ReportedName = Text.refine(name => name === name.trim(), "must be a plain name")

// The model that the provider says it ran, or the configured one if it gives no usable name.
export function chargedModel({ provider, model }: { provider: string; model: string }, reported: unknown): string {
  return `${provider}/${ReportedName.safeParse(reported).data ?? model}`
}

// The only way in which a paid request leaves this process. The gate stands at the request itself, so no retry, no later call
// of a run and no new caller can go around it. A redirect could take the prompt to another host, and each hop would be a
// request that nobody counted. Bun gives up a request after some minutes without a byte. `hasDeadline` says that the run ends
// it instead, because a model can write for longer than that before it answers.
export const paidFetch = (gate: PaidCallGate, hasDeadline = false): typeof fetch =>
  Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => gate.issue(() => fetch(input, { ...init, redirect: "manual", ...(hasDeadline && { timeout: false }) })), {
    preconnect: fetch.preconnect,
  })

// The one limit on concurrent vendor calls in this process.
export class CallSlots {
  private readonly waiting: (() => void)[] = []
  private used = 0

  constructor(private limit: number) {}

  // Calls that run above a lower limit end as they are, and none starts until there is room.
  resize(limit: number): void {
    this.limit = limit
    this.admit()
  }

  async use<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    await this.acquire(signal)
    try {
      throwIfStopped(signal)
      return await work()
    } finally {
      this.used -= 1
      this.admit()
    }
  }

  private admit(): void {
    while (this.used < this.limit && this.waiting.length > 0) {
      this.used += 1
      this.waiting.shift()!()
    }
  }

  private async acquire(signal: AbortSignal | undefined): Promise<void> {
    throwIfStopped(signal)
    if (this.used < this.limit) {
      this.used += 1
      return
    }
    await new Promise<void>((resolve, reject) => {
      const enter = () => {
        signal?.removeEventListener("abort", leave)
        resolve()
      }
      const leave = () => {
        this.waiting.splice(this.waiting.indexOf(enter), 1)
        reject(stopReason(signal!))
      }
      this.waiting.push(enter)
      signal?.addEventListener("abort", leave, { once: true })
    })
  }
}

// `next` prepares each physical call once it has its slot, so a retry and a call that waited use the profile and the key of
// that moment.
export async function callWithRetries<T>(slots: CallSlots, signal: AbortSignal | undefined, next: () => Promise<ModelCall<T>>): Promise<Completed<T>> {
  for (let attempt = 1; ; attempt += 1) {
    const { call, outcome } = await slots.use(signal, async () => {
      const call = await next()
      throwIfStopped(signal)
      return { call, outcome: await callOnce(call, attempt) }
    })
    if (!("failure" in outcome)) return outcome
    const { error, transient, retryAfterMs = 0 } = outcome.failure
    if (!transient || attempt === MAX_ATTEMPTS || call.isRead?.()) throw withProfile(error, call)
    await untilStopped(Bun.sleep(Math.max(RETRY_DELAY_MS * 2 ** (attempt - 1), retryAfterMs)), signal)
  }
}

// One physical call. A failed trace write rejects from here, so it can never cause a retry. The end is recorded even
// after the signal aborted.
export async function callOnce<T>(
  call: ModelCall<T>,
  attempt: number,
): Promise<Completed<T> | { failure: Failure }> {
  // Before the call costs a place in the budget. The gate decides once more at the request itself.
  await call.gate.check()
  if (call.allowance?.startCall() === false) {
    throw new OperationError(OperationErrorCode.BudgetExhausted, "No model call or token is left in this run")
  }
  const callId = crypto.randomUUID()
  const { operation, input, profile, purpose } = call
  const model = { model: `${call.provider}/${call.model}`, profile, attempt, purpose }
  await call.trace?.record({ name: TraceEventName.CallStarted, data: { callId, operation, input, model } })
  const reply = await call.send().catch((error: unknown): Reply<T> => {
    const { usage, model: reported } = rejectedBody(error)
    return {
      output: null,
      charge: { model: chargedModel(call, reported), ...call.readUsage(usage) },
      failure: classify(error, call.signal),
    }
  })
  const { output } = reply
  // Stored with the call, so that a later price does not change what an earlier call is said to have cost.
  const estimatedCost = estimateCost(call.priceOf?.(reply.charge.model) ?? null, reply.charge.usage)
  const charge: ModelCharge = { ...reply.charge, ...(estimatedCost !== undefined && { estimatedCost }) }
  call.allowance?.recordUsage(charge.usage)
  const failure = "failure" in reply ? reply.failure : null
  const trace = await call.trace?.record({
    name: TraceEventName.CallEnded,
    data: { callId, output, failure: failure?.error.toFailure() ?? null, model: charge },
  })
  return "failure" in reply ? { failure: reply.failure } : { value: reply.value, charge, trace }
}

export function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw stopReason(signal)
}

function stopReason({ reason }: AbortSignal): OperationError {
  if (reason instanceof OperationError) return reason
  return reason instanceof Error && reason.name === "TimeoutError"
    ? new OperationError(OperationErrorCode.Timeout, "The deadline passed")
    : new OperationError(OperationErrorCode.Cancelled, "The call was cancelled")
}

// Rejects as soon as the signal aborts. The work itself goes on, so use it only for work that may be abandoned.
export async function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  const stopped = Promise.withResolvers<never>()
  const stop = () => stopped.reject(stopReason(signal))
  signal.addEventListener("abort", stop, { once: true })
  if (signal.aborted) stop()
  try {
    return await Promise.race([work, stopped.promise])
  } finally {
    signal.removeEventListener("abort", stop)
  }
}

const { Misconfigured, InvalidInput, MalformedOutput, Unavailable, UnsupportedCapability } = OperationErrorCode
const STATUS_FAILURES: ReadonlyMap<number, [OperationErrorCode, string]> = new Map([
  [400, [InvalidInput, "The provider rejected the request"]],
  [401, [Misconfigured, "The provider rejected the credentials"]],
  [402, [Misconfigured, "The provider account cannot pay for the call"]],
  [403, [Misconfigured, "The provider denied access"]],
  [404, [Misconfigured, "The provider does not know the model or the endpoint"]],
  [413, [InvalidInput, "The request is too large for the provider"]],
  [422, [InvalidInput, "The provider rejected the request"]],
])
const FEATURE = /\b(tools|tool_choice|tool calling|function calling|response_format|json_schema)\b/i
const UNSUPPORTED = /not support|n't support|unsupported|unavailable|not available/i
// The codes of vendors that answer with a status which would otherwise mean a wrong request or a short wait.
const OUT_OF_CREDIT = /"(insufficient_quota|credit_balance_exhausted|\w+_(spend|usage)_limit_exceeded|Arrearage)"/

// What an answer that the SDK rejected says about its cost. The rest of the body can hold anything and stays here.
const RejectedBody = z.object({ usage: z.unknown(), model: z.unknown() }).partial().catch({})

function rejectedBody(error: unknown): z.infer<typeof RejectedBody> {
  if (InvalidResponseDataError.isInstance(error)) return RejectedBody.parse(error.data)
  if (!APICallError.isInstance(error)) return {}
  try {
    const { usage, model } = RejectedBody.parse(JSON.parse(error.responseBody ?? ""))
    // An error response ran no model, and it may echo anything.
    return error.statusCode === HTTP_OK ? { usage, model } : { usage }
  } catch {
    return {}
  }
}

// Whether `classify` knows what this error in a stream means. A stream that just ends is one of those that it does not.
export const isExplained = (error: unknown): boolean =>
  error instanceof OperationError || [APICallError, JSONParseError, TypeValidationError].some(known => known.isInstance(error))

// Only fixed text leaves this function. A vendor error can hold headers, URLs and bodies, so it is not even a `cause`.
function classify(error: unknown, signal: AbortSignal | undefined): Failure {
  const permanent = (code: OperationErrorCode, message: string) => ({
    error: new OperationError(code, message),
    transient: false,
  })
  if (signal?.aborted) return { error: stopReason(signal), transient: false }
  if (error instanceof OperationError) return { error, transient: false }
  if (InvalidResponseDataError.isInstance(error)) return permanent(MalformedOutput, "The provider answer is incomplete")
  // Only a stream reports these by themselves.
  if (JSONParseError.isInstance(error) || TypeValidationError.isInstance(error)) return permanent(MalformedOutput, "The provider answer is unreadable")
  if (!APICallError.isInstance(error)) return permanent(Unavailable, "The model call failed unexpectedly")

  const { statusCode, responseBody = "", responseHeaders } = error
  // A provider in front of others can report a failure of one of them in an answer that is itself successful.
  const status = statusCode && statusCode < 300 ? (failureIn(responseBody) ?? statusCode) : statusCode
  if (OUT_OF_CREDIT.test(responseBody)) return permanent(Misconfigured, "The provider account is out of credit")
  if (error.isRetryable || (status !== statusCode && isPassing(status))) {
    const message = status && status >= 400 ? `The provider is unavailable (HTTP ${status})` : "The connection failed"
    const retryAfterMs = Number(responseHeaders?.["retry-after"] ?? 0) * 1000 || 0
    return { error: new OperationError(Unavailable, message), transient: retryAfterMs <= MAX_RETRY_DELAY_MS, retryAfterMs }
  }
  if (status === undefined) return permanent(Unavailable, "The connection failed")
  if (status < 300) return permanent(MalformedOutput, "The provider answer is unreadable")
  if (status < 400) return permanent(Misconfigured, `The endpoint has moved (HTTP ${status})`)
  const [code, message] = STATUS_FAILURES.get(status) ?? [Unavailable, "The provider gave an unexpected answer"]
  if (code === InvalidInput && FEATURE.test(responseBody) && UNSUPPORTED.test(responseBody)) {
    return permanent(UnsupportedCapability, `The model does not support tools or structured output as requested (HTTP ${status})`)
  }
  return permanent(code, `${message} (HTTP ${status})`)
}

const FailureInside = z.object({ error: z.object({ code: z.number().int().min(400).max(599) }) })
function failureIn(body: string): number | null {
  try {
    return FailureInside.safeParse(JSON.parse(body)).data?.error.code ?? null
  } catch {
    return null
  }
}
const isPassing = (status = 0) => status === 408 || status === 429 || status >= 500

// Says which profile a configuration failure belongs to, so that an operator knows what to correct.
function withProfile(error: OperationError, { profile, provider, model }: ModelCall<unknown>): OperationError {
  if (error.code !== OperationErrorCode.Misconfigured || error instanceof ModelConfigurationError) return error
  return new ModelConfigurationError(error.message, { profile, provider, model })
}
