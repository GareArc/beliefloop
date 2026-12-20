import {
  type CognitiveRead,
  JsonValue,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type RunScope,
  Text,
  type Traced,
  type TracedCognitiveRead,
  TraceEventName,
  type TraceRecorder,
} from "../../../contracts"

// Bytes never enter a trace. The SourceRef recorded beside them is enough to read them again. JSON has no NaN or infinity
// and would hold null instead, so those are refused.
export function toJson(value: unknown): JsonValue {
  // A Buffer reaches a replacer already converted by its own `toJSON`, so this looks at the original.
  function withoutBytes(this: Record<string, unknown>, key: string, item: unknown) {
    if (typeof item === "number" && !Number.isFinite(item)) {
      throw new OperationError(OperationErrorCode.InvalidInput, "A trace cannot hold a number that is not finite")
    }
    return this[key] instanceof Uint8Array ? undefined : item
  }
  return JsonValue.parse(JSON.parse(JSON.stringify(value, withoutBytes) ?? "null"))
}

// A message can repeat what a vendor sent, and an event cannot hold NUL or an unpaired surrogate in its text. The failure
// must be recorded anyway, so such characters become U+FFFD, and a blank message becomes the code.
export function recordableFailure(error: OperationError): OperationFailure {
  const failure = error.toFailure()
  const message = failure.message.replaceAll("\u0000", "\ufffd").toWellFormed()
  return { ...failure, message: Text.safeParse(message).success ? message : failure.code }
}

// Records one call with its start and with its result or failure. A call that ends in any other error, such as a bug,
// stays without an end: there is no failure code for it, and its message may hold a secret. So does a failed call whose
// end cannot be recorded, because the caller has to see why the call failed.
export async function tracedCall<T>(
  recorder: TraceRecorder,
  operation: string,
  input: unknown,
  call: () => Promise<T>,
): Promise<Traced<T>> {
  const callId = crypto.randomUUID()
  await recorder.record({ name: TraceEventName.CallStarted, data: { callId, operation, input: toJson(input) } })
  const end = (output: JsonValue, failure: OperationFailure | null) =>
    recorder.record({ name: TraceEventName.CallEnded, data: { callId, output, failure } })
  let result: T
  try {
    result = await call()
  } catch (error) {
    if (error instanceof OperationError) await end(null, recordableFailure(error)).catch(() => {})
    throw error
  }
  return { result, trace: await end(toJson(result), null) }
}

export function traceReads(read: CognitiveRead, scope: RunScope): TracedCognitiveRead {
  const recorder = scope.trace
  return {
    search: query => tracedCall(recorder, "read.search", query, () => read.search(query, scope)),
    get: ref => tracedCall(recorder, "read.get", ref, () => read.get(ref)),
    readSource: (ref, options) =>
      tracedCall(recorder, "read.source", { ref, ...options }, () => read.readSource(ref, options)),
    listCapabilities: () => tracedCall(recorder, "read.capabilities", null, () => read.listCapabilities()),
    invoke: (capability, input) =>
      tracedCall(recorder, "read.invoke", { capability, input }, () => read.invoke(capability, input, scope)),
  }
}
