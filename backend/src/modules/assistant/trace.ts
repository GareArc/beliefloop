import { type OperationFailure, OperationError, OperationErrorCode, TRACE_EVENT_DATA, TraceEventName, type TraceRecorder } from "@beliefloop/contracts"

// The task of an answer. Whoever shows or counts the work of the server knows by it that this is the question of one member.
export const ASSISTANT_TASK_PREFIX = "assistant/"

// These can quote what a model wrote or was sent.
const QUOTING: ReadonlySet<OperationErrorCode> = new Set([OperationErrorCode.MalformedOutput, OperationErrorCode.InvalidInput])
const withoutQuote = (failure: OperationFailure | null) => (failure && QUOTING.has(failure.code) ? { ...failure, message: "Not recorded, because the question is private" } : failure)

// Trace is shared and kept for good, and a conversation belongs to one member who can delete it. So the run of an answer
// records that each model was called, with its usage and its failure, and no word of what was asked, found or answered.
export function withoutContent(recorder: TraceRecorder): TraceRecorder {
  return {
    async record(event) {
      switch (event.name) {
        case TraceEventName.RunStarted:
          return recorder.record(event)
        case TraceEventName.CallStarted:
          return recorder.record({ name: TraceEventName.CallStarted, data: { ...TRACE_EVENT_DATA[TraceEventName.CallStarted].parse(event.data), input: null } })
        case TraceEventName.CallEnded: {
          const data = TRACE_EVENT_DATA[TraceEventName.CallEnded].parse(event.data)
          return recorder.record({ name: TraceEventName.CallEnded, data: { ...data, output: null, failure: withoutQuote(data.failure) } })
        }
        case TraceEventName.RunEnded: {
          const data = TRACE_EVENT_DATA[TraceEventName.RunEnded].parse(event.data)
          return recorder.record({ name: TraceEventName.RunEnded, data: { ...data, failure: withoutQuote(data.failure) } })
        }
        default:
          throw new OperationError(OperationErrorCode.Forbidden, `An answer of the assistant records no ${event.name}`)
      }
    },
    async recordJudgment() {
      throw new OperationError(OperationErrorCode.Forbidden, "The assistant judges nothing")
    },
  }
}
