import {
  ActorKind,
  type Belief,
  BeliefDraft,
  beliefKey,
  type BeliefRef,
  type Commit,
  createsOf,
  type Id,
  JUDGING_ROLES,
  type Mutation,
  MutationType,
  type OutputPosition,
  outputsOf,
  OutputType,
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
type Decision = (Production & { mutation: Mutation })[]

// Every recorded decision of one operation, as the changes that it asks for. Attempts can record different maintenance.
function decisionsOf(operationId: Id, events: TraceEvent[]): Decision[] {
  const ofOperation = (record: { operationId: Id }) => record.operationId === operationId
  const judgments = dataOf(events, TraceEventName.JudgmentRecorded).filter(ofOperation)
  return [
    ...judgments.map(judgment =>
      outputsOf(judgment, OutputType.Inferred).map(({ position, output: { draft, reads } }) => ({
        mutation: { type: MutationType.Create, draft },
        reads,
        seed: judgment.results[position.resultIndex]!.seed,
      })),
    ),
    ...dataOf(events, TraceEventName.MaintenanceRecorded)
      .filter(ofOperation)
      .map(({ changes }) => changes),
  ]
}

const sameRef = (a: BeliefRef | null, b: BeliefRef | null) => (a && beliefKey(a)) === (b && beliefKey(b))

const fits = (decision: Decision, { changes }: Commit) =>
  decision.length === changes.length &&
  decision.every(({ mutation }, index) =>
    sameRef(mutation.type === MutationType.Create ? null : mutation.target, changes[index]!.before),
  )

// Parsing puts the fields in one order, which the storage does not keep.
const contentOf = (draft: unknown) => JSON.stringify(BeliefDraft.safeParse(draft).data)

function wrote(mutation: Mutation, belief: Belief): boolean {
  if (mutation.type === MutationType.Retire) return belief.retirement_reason === mutation.reason
  const { id: _id, revision: _revision, recorded_at: _at, retirement_reason: _reason, ...draft } = belief
  return contentOf(mutation.draft) === contentOf(draft)
}

// Finds the recorded decision that wrote `belief` as `commit.changes[index]`. Null if none fits the commit and the words
// of the Belief, or if several do and name different calls, because then nothing proves which of them it was.
export function productionOf(commit: Commit, index: number, belief: Belief, events: TraceEvent[]): Production | null {
  const written = decisionsOf(commit.operation_id, events)
    .filter(decision => fits(decision, commit) && wrote(decision[index]!.mutation, belief))
    .map(decision => decision[index]!)
  const distinct = new Set(written.map(({ reads }) => JSON.stringify(reads)))
  return distinct.size === 1 ? written[0]! : null
}

export const MissingPart = {
  Operation: "operation",
  Run: "run",
  Decision: "decision",
  Commit: "commit",
  Reviews: "reviews",
} as const
export type MissingPart = ValueOf<typeof MissingPart>

// - operation: something names it as its cause, and neither a run nor a commit of it was found.
// - run: an operation committed, but no run of it was found.
// - decision: a role that records its decisions committed, but no one record is proven to be the decision it wrote.
// - commit: a recorded decision has changes to write, or a Belief exists, but no commit shows them.
// - reviews: a recorded judgment asks a question that was not published.
export type MissingLink =
  | { operationId: Id; missing: MissingPart }
  | { belief: BeliefRef; missing: typeof MissingPart.Commit }

const NAMING_OPERATION: ReadonlySet<string> = new Set([
  TraceEventName.RunStarted,
  TraceEventName.JudgmentRecorded,
  TraceEventName.MaintenanceRecorded,
])

const recordsDecisions = (kind: ActorKind) => JUDGING_ROLES.has(kind) || kind === ActorKind.Dream

const positionKey = (operationId: Id, { resultIndex, outputIndex }: OutputPosition) =>
  `${operationId} ${resultIndex}.${outputIndex}`

// Links that the records of a resolution expect and that it does not hold. A run that decided to create and ask nothing
// expects none. Work that was interrupted or rejected shows up here too, because its outcome does not exist.
export function findMissingLinks({ events, beliefs, commits, reviews, unavailable }: TraceResolution): MissingLink[] {
  const invocations = dataOf(events, TraceEventName.RunStarted).map(({ invocation }) => invocation)
  const judgments = dataOf(events, TraceEventName.JudgmentRecorded)
  const maintenance = dataOf(events, TraceEventName.MaintenanceRecorded)

  const committed = new Set(commits.map(({ operation_id }) => operation_id))
  const traced = new Set([
    ...invocations.map(({ taskId }) => taskId),
    ...[...judgments, ...maintenance].map(({ operationId }) => operationId),
  ])
  // A run that lost the events naming its operation could belong to any, so nothing is then said to be untraced.
  const named = new Set(events.filter(({ name }) => NAMING_OPERATION.has(name)).map(({ runId }) => runId))
  const lost = unavailable.filter(reference => "sequence" in reference)
  const allNamed = [...events, ...lost].every(({ runId }) => named.has(runId))
  const untraced = (operationIds: Id[]) => (allNamed ? operationIds.filter(id => !traced.has(id)) : [])

  const causes = [...commits, ...invocations].flatMap(({ causes }) => causes)
  const byKey = new Map(beliefs.map(belief => [beliefKey({ belief_id: belief.id, revision: belief.revision }), belief]))
  const undecided = commits.filter(commit => {
    if (!recordsDecisions(commit.actor.kind)) return false
    const written = commit.changes.flatMap(({ after }, index) => {
      const belief = byKey.get(beliefKey(after))
      return belief ? [productionOf(commit, index, belief, events)] : []
    })
    return written.includes(null) || !decisionsOf(commit.operation_id, events).some(decision => fits(decision, commit))
  })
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
    ...links(MissingPart.Operation, untraced(causes).filter(id => !committed.has(id))),
    ...links(MissingPart.Run, untraced([...committed])),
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
