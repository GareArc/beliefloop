import { type Id, OperationError, OperationErrorCode, TraceEventName, type TraceRef } from "@beliefloop/contracts"
import type { NewTraceEvent, StoredRun, TraceRun, TraceStore } from "../../src/modules/trace"

// SIMULATED. Keeps the rules of the store in memory. It proves nothing about durability or about several processes.
export function createMemoryTraceStore(): TraceStore & { lose(event: TraceRef): Promise<void> } {
  const runs = new Map<Id, StoredRun>()

  const append = ({ runId, taskId }: TraceRun, event: NewTraceEvent) => {
    const run = runs.get(runId) ?? { runId, taskId, events: [], recorded: 0 }
    if (run.taskId !== taskId) {
      throw new OperationError(OperationErrorCode.InvalidInput, "This run belongs to another task")
    }
    runs.set(runId, run)
    const trace = { runId, sequence: run.recorded++ }
    run.events.push(structuredClone({ ...trace, ...event }))
    return trace
  }
  const attemptsOf = (operationId: Id) => [...runs.values()].filter(({ taskId }) => taskId === operationId)
  const judgmentOf = (operationId: Id) =>
    attemptsOf(operationId)
      .flatMap(({ events }) => events)
      .find(({ name }) => name === TraceEventName.JudgmentRecorded) ?? null

  return {
    append: async (run, event) => append(run, event),
    appendJudgment: async (run, event) => (judgmentOf(run.taskId) ? null : append(run, event)),
    findRun: async runId => structuredClone(runs.get(runId) ?? null),
    runsOf: async operationId => attemptsOf(operationId).map(({ runId }) => runId),
    findJudgment: async operationId => structuredClone(judgmentOf(operationId)),
    async findJudgmentsNaming(beliefIds) {
      const names = beliefIds.map(id => `"belief_id":${JSON.stringify(id)}`)
      const judgments = [...runs.values()].flatMap(({ events }) => events).filter(({ name }) => name === TraceEventName.JudgmentRecorded)
      return structuredClone(judgments.filter(({ data }) => names.some(name => JSON.stringify(data).includes(name))))
    },
    async lose({ runId, sequence }) {
      const run = runs.get(runId)!
      run.events = run.events.filter(event => event.sequence !== sequence)
    },
  }
}
