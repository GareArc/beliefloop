import type { z } from "zod"
import {
  type ActorKind,
  type ActorRef,
  type BeliefRef,
  type CanonicalReader,
  type Commit,
  type Id,
  type LifecycleManager,
  type ReadOutcome,
  type Source,
  type Timestamp,
  TraceEvent,
  type TraceRef,
} from "@beliefloop/contracts"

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

// One recorded judgment without its content. `actor` is that of the run that recorded it.
export type JudgmentEntry = { operationId: Id; trace: TraceRef; recordedAt: Timestamp; actor: ActorRef }

// Lists of what was recorded, for screens. A recorded event never changes, so a reader can keep what it has read.
export interface TraceCatalog {
  // Every recorded judgment, the last one first.
  judgments(): Promise<JudgmentEntry[]>
  // Every run of this role, the last one first.
  runsBy(kind: ActorKind): Promise<TraceRun[]>
  // These exact events, in no particular order. One that does not exist is left out.
  eventsAt(refs: TraceRef[]): Promise<TraceEvent[]>
  // All events of these runs, by run and then in sequence order.
  eventsOf(runIds: Id[]): Promise<TraceEvent[]>
}

// The canonical records that a trace refers to. Exact lookups only, so that history never depends on an index.
// The stores of M1 fit this shape as they are.
export type CanonicalFacts = {
  beliefs: Pick<CanonicalReader, "get">
  sources: { findSource(sourceId: Id): Promise<ReadOutcome<Source>> }
  log: Pick<LifecycleManager, "findCommit"> & {
    // The commit that created this Belief, and the one that retired it.
    findCreation(ref: BeliefRef): Promise<ReadOutcome<Commit>>
    findRetirement(ref: BeliefRef): Promise<ReadOutcome<Commit>>
  }
}
