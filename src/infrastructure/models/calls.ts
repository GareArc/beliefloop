import { APICallError, InvalidResponseDataError } from "ai"
import {
  type JsonValue,
  type ModelCharge,
  OperationError,
  OperationErrorCode,
  type RunAllowance,
  TraceEventName,
  type TraceRecorder,
  type TraceRef,
} from "../../../contracts"

const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 500

// `transient` means that the same request may work a moment later.
export type Failure = { error: OperationError; transient: boolean }

// What one physical call brought back. A rejected answer keeps its output and its charge.
export type Reply<T> = { output: JsonValue; charge: ModelCharge } & ({ value: T } | { failure: Failure })

export type ModelCall<T> = {
  operation: string
  model: string
  input: { [key: string]: JsonValue }
  send: () => Promise<Reply<T>>
  signal?: AbortSignal
  trace?: TraceRecorder
  allowance?: RunAllowance
}

export type Completed<T> = { value: T; charge: ModelCharge; trace?: TraceRef }

// The one limit on concurrent vendor calls in this process.
export class CallSlots {
  private readonly waiting: (() => void)[] = []

  constructor(private free: number) {}

  async use<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    await this.acquire(signal)
    try {
      throwIfStopped(signal)
      return await work()
    } finally {
      this.release()
    }
  }

  private async acquire(signal: AbortSignal | undefined): Promise<void> {
    throwIfStopped(signal)
    if (this.free > 0) {
      this.free -= 1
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

  private release(): void {
    const next = this.waiting.shift()
    if (next) next()
    else this.free += 1
  }
}

export async function callWithRetries<T>(slots: CallSlots, call: ModelCall<T>): Promise<Completed<T>> {
  for (let attempt = 1; ; attempt += 1) {
    const outcome = await slots.use(call.signal, () => callOnce(call, attempt))
    if (!("failure" in outcome)) return outcome
    if (!outcome.failure.transient || attempt === MAX_ATTEMPTS) throw outcome.failure.error
    await untilStopped(Bun.sleep(RETRY_DELAY_MS * 2 ** (attempt - 1)), call.signal)
  }
}

// One physical call. A failed trace write rejects from here, so it can never cause a retry. The end is recorded even
// after the signal aborted.
export async function callOnce<T>(
  call: ModelCall<T>,
  attempt: number,
): Promise<Completed<T> | { failure: Failure }> {
  if (call.allowance?.startCall() === false) {
    throw new OperationError(OperationErrorCode.BudgetExhausted, "No model call or token is left in this run")
  }
  const callId = crypto.randomUUID()
  await call.trace?.record({
    name: TraceEventName.CallStarted,
    data: { callId, operation: call.operation, input: { ...call.input, model: call.model, attempt } },
  })
  const reply = await call.send().catch(
    (error: unknown): Reply<T> => ({
      output: null,
      charge: { model: call.model, usage: null },
      failure: classify(error, call.signal),
    }),
  )
  const { output, charge } = reply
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
const UNSUPPORTED_FEATURE = /\b(tools|tool_choice|tool calling|function calling|response_format|json_schema)\b/i

// Only fixed text leaves this function. A vendor error can hold headers, URLs and bodies, so it is not even a `cause`.
function classify(error: unknown, signal: AbortSignal | undefined): Failure {
  const permanent = (code: OperationErrorCode, message: string) => ({
    error: new OperationError(code, message),
    transient: false,
  })
  if (signal?.aborted) return { error: stopReason(signal), transient: false }
  if (error instanceof OperationError) return { error, transient: false }
  if (InvalidResponseDataError.isInstance(error)) return permanent(MalformedOutput, "The provider answer is incomplete")
  if (!APICallError.isInstance(error)) return permanent(Unavailable, "The model call failed unexpectedly")

  const status = error.statusCode
  if (error.isRetryable) {
    const message = status && status >= 400 ? `The provider is unavailable (HTTP ${status})` : "The connection failed"
    return { error: new OperationError(Unavailable, message), transient: true }
  }
  if (status === undefined) return permanent(Unavailable, "The connection failed")
  if (status < 300) return permanent(MalformedOutput, "The provider answer is unreadable")
  const [code, message] = STATUS_FAILURES.get(status) ?? [Unavailable, "The provider gave an unexpected answer"]
  if (code === InvalidInput && UNSUPPORTED_FEATURE.test(error.responseBody ?? "")) {
    return permanent(UnsupportedCapability, `The model does not support tools or structured output as requested (HTTP ${status})`)
  }
  return permanent(code, `${message} (HTTP ${status})`)
}
