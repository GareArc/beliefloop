import {
  isRecording,
  ActorKind,
  type ActorRef,
  type BeliefRef,
  beliefKey,
  BeliefState,
  type Candidate,
  type CandidateReviewer,
  type CommitFeed,
  type CanonicalReader,
  Decision,
  type ExecutionContext,
  type Id,
  type LifecycleManager,
  type OpenTicketReader,
  OperationError,
  OperationErrorCode,
  outputsOf,
  OutputType,
  type ProjectionMonitor,
  PublicationStatus,
  ReadStatus,
  type RecordedDisposition,
  type RecordedJudgment,
  ReviewDelivery,
  type RunBudget,
  type Ticket,
  type TicketPublisher,
  TRACE_EVENT_DATA,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
} from "@beliefloop/contracts"
import { tracedCall } from "../modules/trace"
import { type Adjustable, present } from "../shared/adjustable"
import type { Clock } from "../shared/clock"
import { type AttemptOptions, type AttemptPorts, exhausted, forRole, resume, stillDecided } from "./attempt"
import { historyOf } from "./budget"
import { type CandidateOutcome, type CandidatePolicy, CandidateState, type CandidateStore, type ReviewRound, type StoredCandidate } from "./candidates"
import type { DispatchTask } from "./dispatch-store"

// Open Tickets that one review compares with its candidate.
const MAX_RELATED = 10

const SKEPTIC: ActorRef = { kind: ActorKind.Skeptic, id: ActorKind.Skeptic }

export type ReviewLimits = { tokens: number; modelCalls: number; timeoutMs: number; projectionWaitMs: number }

export type ReviewPorts = AttemptPorts & {
  reviewer: CandidateReviewer
  publisher: TicketPublisher
  tickets: OpenTicketReader
  candidates: Pick<CandidateStore, "find" | "conclude">
  beliefs: Pick<CanonicalReader, "get"> & Pick<CommitFeed, "snapshot">
  commits: Pick<LifecycleManager, "findCommit">
  reader: Pick<TraceReader, "findJudgment">
  monitor: ProjectionMonitor
  clock: Pick<Clock, "now">
  limits: Adjustable<ReviewLimits>
  policy: CandidatePolicy
}

export type ReviewTask = Pick<DispatchTask, "taskId" | "causes"> & { review: ReviewRound; claim: Id }

// Makes one attempt at the final review of a candidate and resolves once the candidate has its outcome. Each step looks
// first for what an interrupted attempt left: the outcome, then the recorded disposition. The publisher gives the same
// Ticket for the same candidate. So a crash at any point costs neither a second Ticket nor a second review.
export function createReview(ports: ReviewPorts) {
  const { policy } = ports

  async function findDisposition({ taskId }: ExecutionContext, candidate: Candidate): Promise<RecordedDisposition | null> {
    const events = await historyOf(ports.traces, taskId)
    const dispositions = events.filter(({ name }) => name === TraceEventName.DispositionRecorded)
    const found = dispositions.map(({ runId, sequence, data }) => ({
      trace: { runId, sequence },
      disposition: TRACE_EVENT_DATA[TraceEventName.DispositionRecorded].parse(data),
    }))
    return found.find(({ disposition }) => isSame(disposition.candidate, candidate)) ?? null
  }

  async function findRetired(refs: BeliefRef[]): Promise<BeliefRef[]> {
    const reads = await Promise.all(refs.map(ref => ports.beliefs.get(ref)))
    return refs.filter((_, index) => {
      const read = reads[index]!
      return read.status !== ReadStatus.Ok || read.value.state === BeliefState.Retired
    })
  }

  async function recordsOf({ operationId }: Candidate) {
    const [judgment, commit] = await Promise.all([ports.reader.findJudgment(operationId), ports.commits.findCommit(operationId)])
    if (judgment.status !== ReadStatus.Ok) {
      throw new OperationError(OperationErrorCode.InvalidInput, "The judgment of this candidate is not recorded")
    }
    return { recorded: judgment.value, commit: commit.status === ReadStatus.Ok ? commit.value : null }
  }

  // The open Tickets that may already ask the same: they share a Belief with the candidate, or a premise of a conclusion
  // that it rests on. Sharing evidence only selects what to compare. Every candidate that was due before this one and
  // shares a dependency has its outcome by now, see `independentOf`. A Ticket keeps the delivery with which it was
  // published, so one on the board does not stand for a priority question: as its repetition the question would reach
  // nobody's inbox.
  async function findRelated(isPriority: boolean, dependencies: BeliefRef[]): Promise<Ticket[]> {
    const reads = await Promise.all(dependencies.map(ref => ports.beliefs.get(ref)))
    const beneath = reads.flatMap(read => (read.status === ReadStatus.Ok ? read.value.basis.premise_refs : []))
    const open = await ports.tickets.findOpen(uniqueRefs([...dependencies, ...beneath]), MAX_RELATED)
    return isPriority ? open.filter(ticket => ticket.delivery === ReviewDelivery.Notify) : open
  }

  async function decide({ candidate }: ReviewRound, records: Awaited<ReturnType<typeof recordsOf>>, dependencies: BeliefRef[], waitMs: number, context: ExecutionContext) {
    // The review searches for evidence against the candidate, so it needs everything that was committed until now.
    const { watermark: minWatermark } = await ports.beliefs.snapshot()
    await tracedCall(context.trace, "projection.wait", { minWatermark, waitMs }, () =>
      ports.monitor.waitFor(minWatermark, waitMs, context.signal),
    )
    context.signal.throwIfAborted()
    const own = forRole(context)
    const isPriority = outputsOf(records.recorded.record, OutputType.Review).some(
      ({ position, output }) => isSame({ ...candidate, output: position }, candidate) && output.intent.delivery === ReviewDelivery.Notify,
    )
    const related = await findRelated(isPriority, dependencies)
    await ports.reviewer.review(structuredClone({ candidate, ...records, related }), { ...own, trace: reviewingOnly(context.trace, related) })
    const decision = await findDisposition(context, candidate)
    if (decision) return decision
    throw new OperationError(OperationErrorCode.MalformedOutput, "The reviewer ended without recording a disposition")
  }

  async function publish(
    approval: RecordedDisposition,
    { recorded, commit }: Awaited<ReturnType<typeof recordsOf>>,
    { dependencies, round }: StoredCandidate,
    { trace, signal }: ExecutionContext,
  ): Promise<CandidateOutcome> {
    signal.throwIfAborted()
    const proposer = await proposerOf(recorded)
    const { candidate } = approval.disposition
    const { result } = await tracedCall(trace, "ticket.publish", { candidate, approval: approval.trace }, () =>
      ports.publisher.publish({ record: recorded.record, proposer, commit, approval }),
    )
    if (result.status === PublicationStatus.Published) return { state: CandidateState.Published, ticketId: result.ticket.id }
    const own = new Set(dependencies.map(beliefKey))
    const ofCandidate = result.outdated.filter(ref => own.has(beliefKey(ref)))
    if (ofCandidate.length > 0) return outdated(ofCandidate)
    return again(round, `The approval rests on ${namesOf(result.outdated)}, which is no longer Active`)
  }

  async function proposerOf({ trace }: RecordedJudgment): Promise<ActorRef> {
    const start = (await ports.traces.findRun(trace.runId))?.events.find(({ name }) => name === TraceEventName.RunStarted)
    if (!start) throw new OperationError(OperationErrorCode.InvalidInput, "The run of the judgment has no recorded start")
    const { actor } = TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(start.data).invocation
    if (!isRecording(actor)) throw new OperationError(OperationErrorCode.InvalidInput, "The run of the judgment is of an actor that does not judge")
    return actor
  }

  function again(round: number, reason: string): CandidateOutcome {
    if (round >= policy.reviews) return { state: CandidateState.Unresolved, reason: `No review is left. ${reason}` }
    return { state: CandidateState.Waiting, quietUntil: new Date(ports.clock.now().getTime() + policy.quietMs), reason }
  }

  async function perform(task: ReviewTask, { projectionWaitMs }: ReviewLimits, context: ExecutionContext, { closing }: AttemptOptions): Promise<void> {
    const { candidate, round } = task.review
    const stored = await ports.candidates.find(candidate)
    // An earlier attempt came this far and lost only its settlement.
    if (stored?.state !== CandidateState.Reviewing || stored.round !== round) return
    const conclude = async (outcome: CandidateOutcome) => {
      await tracedCall(context.trace, "candidate.conclude", { candidate, round, outcome: outcome as object }, () =>
        ports.candidates.conclude(task.review, outcome),
      )
    }

    const records = await recordsOf(candidate)
    const earlier = await findDisposition(context, candidate)
    if (!earlier) {
      // The publisher would refuse it whatever the reviewer says, so nobody pays for the review.
      const gone = await findRetired(stored.dependencies)
      if (gone.length > 0) return conclude(outdated(gone))
      if (closing) throw exhausted(closing.lastFailure)
    }
    const decision = earlier ?? (await decide(task.review, records, stored.dependencies, projectionWaitMs, context))
    const { disposition } = decision
    if (disposition.decision === Decision.Suppress) {
      return conclude({ state: CandidateState.Suppressed, reason: disposition.basis.reason })
    }
    if (disposition.decision === Decision.Recheck) return conclude(again(round, disposition.reason))
    await conclude(
      await publish(decision, records, stored, context).catch(error => {
        throw closing && error instanceof OperationError ? stillDecided(error) : error
      }),
    )
  }

  return async (task: ReviewTask, options: AttemptOptions = {}): Promise<void> => {
    const { taskId, causes, claim } = task
    const limits = await present(ports.limits)
    const budget: RunBudget = { maxTokens: limits.tokens, maxModelCalls: limits.modelCalls, timeoutMs: limits.timeoutMs }
    const invocation = await resume(ports, { taskId, causes, actor: SKEPTIC }, budget)
    await ports.runnerFor({ taskId, claim }).run(invocation, context => perform(task, limits, context, options), options.stop)
  }
}
export type Review = ReturnType<typeof createReview>

const isSame = (a: Candidate, b: Candidate) =>
  a.operationId === b.operationId && a.output.resultIndex === b.output.resultIndex && a.output.outputIndex === b.output.outputIndex

const uniqueRefs = (refs: BeliefRef[]) => [...new Map(refs.map(ref => [beliefKey(ref), ref])).values()]
const namesOf = (refs: BeliefRef[]) => refs.map(beliefKey).join(", ")
// Its judgment fixed what the question rests on, so another review could change nothing. What replaced the retired Beliefs
// is a Seed of its own and can lead to a new candidate.
const outdated = (refs: BeliefRef[]): CandidateOutcome => ({
  state: CandidateState.Outdated,
  reason: `It rests on ${namesOf(refs)}, which is no longer Active`,
})

// A review ends with a disposition. It proposes nothing that would need a review again, and it calls a candidate a
// repetition only of an open Ticket that Runtime gave it.
const reviewingOnly = (trace: TraceRecorder, related: Ticket[]): TraceRecorder => ({
  async record(event) {
    const repeats = event.name === TraceEventName.DispositionRecorded && "repeats" in event.data ? event.data.repeats : undefined
    if (repeats !== undefined && !related.some(({ id }) => id === repeats)) {
      throw new OperationError(OperationErrorCode.InvalidInput, "The repeated Ticket was not among the related ones")
    }
    return trace.record(event)
  },
  async recordJudgment() {
    throw new OperationError(OperationErrorCode.Forbidden, "A review cannot record a judgment")
  },
})
