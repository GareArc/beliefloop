import { JudgmentRecord, OperationError, OperationErrorCode, ReadStatus, type TraceReader } from "@beliefloop/contracts"
import { resolveTrace, type TraceReaderPorts } from "./resolve"
import { usageOf } from "./usage"

export function createTraceReader(ports: TraceReaderPorts): TraceReader {
  const { store } = ports
  return {
    resolve: target => resolveTrace(ports, target),

    async findJudgment(operationId) {
      const event = await store.findJudgment(operationId)
      if (!event) return { status: ReadStatus.NotFound }
      const { runId, sequence, data } = event
      return { status: ReadStatus.Ok, value: { trace: { runId, sequence }, record: JudgmentRecord.parse(data) } }
    },

    // Counts the model calls whose end was recorded. A call that started and never ended may have been charged, but no
    // charge is known, so it is left out: `findUnfinishedCalls` lists it, and `breakDownUsage` counts it as unfinished.
    // An empty list means that no model call ended. A run that does not exist is an error instead.
    async usage(runId) {
      const run = await store.findRun(runId)
      if (!run) throw new OperationError(OperationErrorCode.InvalidInput, `There is no run ${runId}`)
      return usageOf(runId, run.events)
    },
  }
}
