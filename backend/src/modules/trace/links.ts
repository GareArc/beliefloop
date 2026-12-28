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
  refOf,
  TRACE_EVENT_DATA,
  type TraceEvent,
  type TraceEventData,
  TraceEventName,
  type TraceRef,
  type TraceResolution,
  type ValueOf,
} from "@beliefloop/contracts"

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
        mutation: { type: MutationType.Create, draft } as const,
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
  decision.every(({ mutation }, index) => {
    const { type, belief } = changes[index]!
    return mutation.type === type && (mutation.type === MutationType.Create || sameRef(mutation.target, belief))
  })

// Whether two contents are equal. Parsing puts the fields in one order, which the storage does not keep. Content that
// cannot be read proves nothing, so it equals nothing.
function isSameContent(a: unknown, b: unknown): boolean {
  const [first, second] = [BeliefDraft.safeParse(a), BeliefDraft.safeParse(b)]
  return first.success && second.success && JSON.stringify(first.data) === JSON.stringify(second.data)
}

function wrote(mutation: Mutation, belief: Belief, { changes }: Commit): boolean {
  if (mutation.type === MutationType.Create) {
    const { id: _id, state: _state, created_at: _at, created_watermark: _watermark, retirement: _retirement, ...draft } = belief
    return isSameContent(mutation.draft, draft)
  }
  const { reason, replacement } = mutation
  const replaced = replacement && ("ref" in replacement ? replacement.ref : changes[replacement.mutationIndex]?.belief)
  return belief.retirement?.reason === reason && sameRef(replaced ?? null, belief.retirement.replaced_by ?? null)
}

// Finds the recorded decision that created or retired `belief` as `commit.changes[index]`. Null if none fits the commit and the words
// of the Belief, or if several do and name different calls, because then nothing proves which of them it was.
export function productionOf(commit: Commit, index: number, belief: Belief, events: TraceEvent[]): Production | null {
  const written = decisionsOf(commit.operation_id, events)
    .filter(decision => fits(decision, commit) && wrote(decision[index]!.mutation, belief, commit))
    .map(decision => decision[index]!)
  const distinct = new Set(written.map(({ reads }) => JSON.stringify(reads)))
  return distinct.size === 1 ? written[0]! : null
}

export const MissingPart = {
  Run: "run",
  Decision: "decision",
  Commit: "commit",
  Tickets: "tickets",
} as const
export type MissingPart = ValueOf<typeof MissingPart>

// - run: an operation committed, but no run of it was found.
// - decision: a role that records its decisions committed, but no one record is proven to be the decision it wrote.
// - commit: a recorded decision has changes to write, or a Belief was created or retired, but no commit shows it.
// - tickets: a recorded judgment asks a question that was not published. That is normal for a private candidate and for
//   one that its reviewer suppressed.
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

// Links between found records that the resolution expects and does not hold. `unavailable` lists the records that were
// not found at all. A run that decided to create and ask nothing expects none. Work that was interrupted or rejected
// shows up here too, because its outcome does not exist.
export function findMissingLinks({ events, beliefs, commits, tickets, unavailable }: TraceResolution): MissingLink[] {
  const invocations = dataOf(events, TraceEventName.RunStarted).map(({ invocation }) => invocation)
  const judgments = dataOf(events, TraceEventName.JudgmentRecorded)
  const maintenance = dataOf(events, TraceEventName.MaintenanceRecorded)

  const committed = new Set(commits.map(({ operation_id }) => operation_id))
  const traced = new Set([
    ...invocations.map(({ taskId }) => taskId),
    ...[...judgments, ...maintenance].map(({ operationId }) => operationId),
  ])
  // A run that lost the events naming its operation could belong to any, so no commit is then said to have no run.
  const named = new Set(events.filter(({ name }) => NAMING_OPERATION.has(name)).map(({ runId }) => runId))
  const lost = unavailable.filter(reference => "sequence" in reference)
  const allNamed = [...events, ...lost].every(({ runId }) => named.has(runId))
  const untraced = allNamed ? [...committed].filter(id => !traced.has(id)) : []

  const byKey = new Map(beliefs.map(belief => [beliefKey(refOf(belief)), belief]))
  const undecided = commits.filter(commit => {
    if (!recordsDecisions(commit.actor.kind)) return false
    const written = commit.changes.flatMap((change, index) => {
      const belief = byKey.get(beliefKey(change.belief))
      return belief ? [productionOf(commit, index, belief, events)] : []
    })
    return written.includes(null) || !decisionsOf(commit.operation_id, events).some(decision => fits(decision, commit))
  })
  const writing = [...judgments.filter(judgment => createsOf(judgment).length > 0), ...maintenance]
  const published = new Set(tickets.map(({ ticket: { candidate } }) => positionKey(candidate.operationId, candidate.output)))
  const unpublished = judgments.filter(judgment =>
    outputsOf(judgment, OutputType.Review).some(
      ({ position }) => !published.has(positionKey(judgment.operationId, position)),
    ),
  )
  const shown = new Set(commits.flatMap(({ changes }) => changes.map(({ type, belief }) => `${type} ${beliefKey(belief)}`)))
  const isShown = ({ id, retirement }: Belief) =>
    shown.has(`${MutationType.Create} ${id}`) && (!retirement || shown.has(`${MutationType.Retire} ${id}`))

  const links = (missing: MissingPart, operationIds: Id[]) =>
    [...new Set(operationIds)].map((operationId): MissingLink => ({ operationId, missing }))
  return [
    ...links(MissingPart.Run, untraced),
    ...links(MissingPart.Decision, undecided.map(({ operation_id }) => operation_id)),
    ...links(MissingPart.Commit, writing.map(({ operationId }) => operationId).filter(id => !committed.has(id))),
    ...links(MissingPart.Tickets, unpublished.map(({ operationId }) => operationId)),
    ...beliefs.filter(belief => !isShown(belief)).map((belief): MissingLink => ({ belief: refOf(belief), missing: MissingPart.Commit })),
  ]
}
