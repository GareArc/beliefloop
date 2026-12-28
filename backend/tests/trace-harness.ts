import { TraceEventName } from "@beliefloop/contracts"
import { createTraceReader, createTraceRecorder, observationsIn, toJson, tracedCall, traceReads, type TraceStore } from "../src/modules/trace"
import type { JudgmentSearchHarness, ReaderHarness } from "./conformance/trace"
import { simulatedFacts } from "./doubles/canonical-facts"
import { SimulatedCore } from "./doubles/cognitive-core"
import { RecordingTickets } from "./doubles/tickets"

// The real recorder, instrumentation and reader over the given store.
export function traceHarness(store: TraceStore, lose: ReaderHarness["lose"]): ReaderHarness {
  const reader: ReaderHarness["reader"] = (facts, tickets) => createTraceReader({ store, facts, tickets })
  const unused = simulatedFacts(new SimulatedCore())
  return {
    instrumentation: { toJson, tracedCall, traceReads },
    lose,
    recorder: (runId, run) => createTraceRecorder({ store }, { runId, ...run }),
    eventsOf: async runId => (await store.findRun(runId))?.events ?? [],
    findJudgment: operationId => reader(unused, new RecordingTickets()).findJudgment(operationId),
    reader,
    observationsIn,
  }
}

// SIMULATED. Goes to the store directly, so a Belief that is named needs no commit.
export function judgmentSearchHarness(store: TraceStore): JudgmentSearchHarness {
  return {
    async store(operationId, judgment) {
      const event = { name: TraceEventName.JudgmentRecorded, data: { operationId, ...judgment }, links: [], timestamp: "2026-01-01T00:00:00.000Z" }
      if (!(await store.appendJudgment({ runId: `run-${operationId}`, taskId: operationId }, event))) throw new Error(`${operationId} is decided`)
    },
    naming: async beliefIds => (await store.findJudgmentsNaming(beliefIds)).map(({ runId }) => runId.slice("run-".length)),
  }
}
