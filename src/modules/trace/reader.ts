import { JudgmentRecord, OperationError, OperationErrorCode, ReadStatus, type TraceReader } from "../../../contracts"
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

    // An empty list means that no model call ended in the run. A run that does not exist is an error instead.
    async usage(runId) {
      const run = await store.findRun(runId)
      if (!run) throw new OperationError(OperationErrorCode.InvalidInput, `There is no run ${runId}`)
      return usageOf(runId, run.events)
    },
  }
}
