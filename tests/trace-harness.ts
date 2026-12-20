import { createTraceReader, createTraceRecorder, toJson, tracedCall, traceReads, type TraceStore } from "../src/modules/trace"
import type { ReaderHarness } from "./conformance/trace"
import { simulatedFacts } from "./doubles/canonical-facts"
import { SimulatedCore } from "./doubles/cognitive-core"
import { RecordingReviewDesk } from "./doubles/interaction"

// The real recorder, instrumentation and reader over the given store.
export function traceHarness(store: TraceStore, lose: ReaderHarness["lose"]): ReaderHarness {
  const reader: ReaderHarness["reader"] = (facts, reviews) => createTraceReader({ store, facts, reviews })
  const unused = simulatedFacts(new SimulatedCore())
  return {
    instrumentation: { toJson, tracedCall, traceReads },
    lose,
    recorder: (runId, run) => createTraceRecorder({ store }, { runId, ...run }),
    eventsOf: async runId => (await store.findRun(runId))?.events ?? [],
    findJudgment: operationId => reader(unused, new RecordingReviewDesk()).findJudgment(operationId),
    reader,
  }
}
