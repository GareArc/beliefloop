import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  type Commit,
  createsOf,
  evidenceOf,
  type Id,
  JUDGING_ROLES,
  MutationType,
  type OutputPosition,
  outputsOf,
  OutputType,
  type RecordedMaintenance,
  TRACE_EVENT_DATA,
  type TraceEvent,
  type TraceEventData,
  TraceEventName,
  type TraceRef,
  type TraceResolution,
  type ValueOf,
} from "../../../contracts"

// The data of every event with this name. Events that a later version added are passed over.
export function dataOf<N extends TraceEventName>(events: TraceEvent[], name: N): TraceEventData<N>[] {
  return events
    .filter(event => event.name === name)
    .map(event => TRACE_EVENT_DATA[name].parse(event.data) as TraceEventData<N>)
}

// What led to one change of a commit: the calls that its output names and, for a judgment, the seed it answers.
export type Production = { reads: TraceRef[]; seed?: BeliefRef }

const sameRef = (a: BeliefRef | null, b: BeliefRef | null) => (a && beliefKey(a)) === (b && beliefKey(b))

const fits = ({ changes }: RecordedMaintenance, commit: Commit) =>
  changes.length === commit.changes.length &&
  changes.every(({ mutation }, index) =>
    sameRef(mutation.type === MutationType.Create ? null : mutation.target, commit.changes[index]!.before),
  )

// Finds the recorded decision behind `commit.changes[index]`. Null if there is none, or if the one recorded under this
// operation does not fit the commit, because then nothing proves that it produced the change.
export function productionOf(commit: Commit, index: number, events: TraceEvent[]): Production | null {
  const ofOperation = ({ operationId }: { operationId: Id }) => operationId === commit.operation_id
  const judgment = dataOf(events, TraceEventName.JudgmentRecorded).find(ofOperation)
  if (judgment) {
    const inferences = outputsOf(judgment, OutputType.Inferred)
    const produced = inferences[index]
    if (!produced || inferences.length !== commit.changes.length) return null
    const { reads } = evidenceOf(judgment, produced.position)
    return { reads, seed: judgment.results[produced.position.resultIndex]!.seed }
  }
  const maintenance = dataOf(events, TraceEventName.MaintenanceRecorded).find(
    record => ofOperation(record) && fits(record, commit),
  )
  const change = maintenance?.changes[index]
  return change ? { reads: change.reads } : null
}

export const MissingPart = {
  Operation: "operation",
  Decision: "decision",
  Commit: "commit",
  Reviews: "reviews",
} as const
export type MissingPart = ValueOf<typeof MissingPart>

// - operation: something names it as its cause, and neither a run nor a commit of it was found.
// - decision: a role that records its decisions committed, but no record fits that commit.
// - commit: a recorded decision has changes to write, or a Belief exists, but no commit shows them.
// - reviews: a recorded judgment asks a question that was not published.
export type MissingLink =
  | { operationId: Id; missing: MissingPart }
  | { belief: BeliefRef; missing: typeof MissingPart.Commit }

const recordsDecisions = (kind: ActorKind) => JUDGING_ROLES.has(kind) || kind === ActorKind.Dream

const positionKey = (operationId: Id, { resultIndex, outputIndex }: OutputPosition) =>
  `${operationId} ${resultIndex}.${outputIndex}`

// Links that the records of a resolution expect and that it does not hold. A run that decided to create and ask nothing
// expects none. Work that was interrupted or rejected shows up here too, because its outcome does not exist.
export function findMissingLinks({ events, beliefs, commits, reviews }: TraceResolution): MissingLink[] {
  const invocations = dataOf(events, TraceEventName.RunStarted).map(({ invocation }) => invocation)
  const judgments = dataOf(events, TraceEventName.JudgmentRecorded)
  const maintenance = dataOf(events, TraceEventName.MaintenanceRecorded)

  const committed = new Set(commits.map(({ operation_id }) => operation_id))
  const known = new Set([
    ...committed,
    ...invocations.map(({ taskId }) => taskId),
    ...[...judgments, ...maintenance, ...reviews].map(({ operationId }) => operationId),
  ])
  const causes = [...commits, ...invocations].flatMap(({ causes }) => causes)
  const undecided = commits.filter(commit => recordsDecisions(commit.actor.kind) && !productionOf(commit, 0, events))
  const writing = [...judgments.filter(judgment => createsOf(judgment).length > 0), ...maintenance]
  const published = new Set(reviews.map(({ operationId, output }) => positionKey(operationId, output)))
  const unpublished = judgments.filter(judgment =>
    outputsOf(judgment, OutputType.Review).some(
      ({ position }) => !published.has(positionKey(judgment.operationId, position)),
    ),
  )
  const changed = new Set(commits.flatMap(({ changes }) => changes.map(({ after }) => beliefKey(after))))

  const links = (missing: MissingPart, operationIds: Id[]) =>
    [...new Set(operationIds)].map((operationId): MissingLink => ({ operationId, missing }))
  return [
    ...links(MissingPart.Operation, causes.filter(id => !known.has(id))),
    ...links(MissingPart.Decision, undecided.map(({ operation_id }) => operation_id)),
    ...links(MissingPart.Commit, writing.map(({ operationId }) => operationId).filter(id => !committed.has(id))),
    ...links(MissingPart.Reviews, unpublished.map(({ operationId }) => operationId)),
    ...beliefs
      .map(({ id, revision }) => ({ belief_id: id, revision }))
      .filter(ref => !changed.has(beliefKey(ref)))
      .map((belief): MissingLink => ({ belief, missing: MissingPart.Commit })),
  ]
}

// The `call.started` events without an end, because the process stopped or an unexpected error ended the call. A model
// call among them may have been charged, but no charge was recorded, so `usage` cannot count it.
export function findUnfinishedCalls(events: TraceEvent[]): TraceEvent[] {
  const callKey = ({ runId, data }: TraceEvent) => `${runId} ${(data as { callId: Id }).callId}`
  const ended = new Set(events.filter(({ name }) => name === TraceEventName.CallEnded).map(callKey))
  return events.filter(event => event.name === TraceEventName.CallStarted && !ended.has(callKey(event)))
}
