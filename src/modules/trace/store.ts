import type { z } from "zod"
import {
  type BeliefRef,
  type CanonicalReader,
  type Commit,
  type Id,
  type LifecycleManager,
  type ReadOutcome,
  type Source,
  TraceEvent,
  type TraceRef,
} from "../../../contracts"

// `taskId` is the operation that this run is one attempt of.
export type TraceRun = { runId: Id; taskId: Id }

export const NewTraceEvent = TraceEvent.omit({ runId: true, sequence: true })
export type NewTraceEvent = z.infer<typeof NewTraceEvent>

// `events` are in sequence order. The run recorded `recorded` events with the sequences from zero, so any other number of
// events proves that the storage lost some.
export type StoredRun = TraceRun & { events: TraceEvent[]; recorded: number }

export interface TraceStore {
  // Both assign the next sequence of the run and resolve once the event is durable. They reject with `invalid_input` if
  // the run already belongs to another task.
  append(run: TraceRun, event: NewTraceEvent): Promise<TraceRef>
  // Also makes the event the one decision of `run.taskId`. Null, with nothing stored, if that operation has one.
  appendJudgment(run: TraceRun, event: NewTraceEvent): Promise<TraceRef | null>
  // Null for a run that recorded nothing.
  findRun(runId: Id): Promise<StoredRun | null>
  // Every attempt of one operation, in the order in which they began. A lost event never hides its run.
  runsOf(operationId: Id): Promise<Id[]>
  findJudgment(operationId: Id): Promise<TraceEvent | null>
  // Every recorded judgment that names one of these Beliefs anywhere, in the order in which they were recorded. Whether it
  // adopted the Belief is for the caller to see.
  findJudgmentsNaming(beliefIds: Id[]): Promise<TraceEvent[]>
}

// The canonical records that a trace refers to. Exact lookups only, so that history never depends on a head or an index.
// The stores of M1 fit this shape as they are.
export type CanonicalFacts = {
  beliefs: Pick<CanonicalReader, "get">
  sources: { findSource(sourceId: Id): Promise<ReadOutcome<Source>> }
  log: Pick<LifecycleManager, "findCommit"> & { findCommitOf(revision: BeliefRef): Promise<ReadOutcome<Commit>> }
}
