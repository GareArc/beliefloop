import {
  ActorKind,
  type ActorRef,
  type BeliefRef,
  beliefKey,
  type Candidate,
  type CandidateReviewer,
  type CommitFeed,
  type CanonicalReader,
  Decision,
  type ExecutionContext,
  type Id,
  isCurrent,
  type LifecycleManager,
  OperationError,
  OperationErrorCode,
  type ProjectionMonitor,
  PublicationStatus,
  ReadStatus,
  type RecordedDisposition,
  type RecordedJudgment,
  type RunBudget,
  type TicketPublisher,
  TRACE_EVENT_DATA,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
} from "../../contracts"
import { tracedCall } from "../modules/trace"
import type { Clock } from "../shared/clock"
import { type AttemptOptions, type AttemptPorts, exhausted, forRole, resume, stillDecided } from "./attempt"
import { historyOf } from "./budget"
import { type CandidateOutcome, type CandidatePolicy, CandidateState, type CandidateStore, type ReviewRound, type StoredCandidate } from "./candidates"
import type { DispatchTask } from "./dispatch-store"

const SKEPTIC: ActorRef = { kind: ActorKind.Skeptic, id: ActorKind.Skeptic }

export type ReviewLimits = { tokens: number; modelCalls: number; timeoutMs: number; projectionWaitMs: number }

export type ReviewPorts = AttemptPorts & {
  reviewer: CandidateReviewer
  publisher: TicketPublisher
  candidates: Pick<CandidateStore, "find" | "conclude">
  beliefs: Pick<CanonicalReader, "get"> & Pick<CommitFeed, "snapshot">
  commits: Pick<LifecycleManager, "findCommit">
  reader: Pick<TraceReader, "findJudgment">
  monitor: ProjectionMonitor
  clock: Pick<Clock, "now">
  limits: ReviewLimits
  policy: CandidatePolicy
}

export type ReviewTask = Pick<DispatchTask, "taskId" | "causes"> & { review: ReviewRound; claim: Id }

// Makes one attempt at the final review of a candidate and resolves once the candidate has its outcome. Each step looks
// first for what an interrupted attempt left: the outcome, then the recorded disposition. The publisher gives the same
// Ticket for the same candidate. So a crash at any point costs neither a second Ticket nor a second review.
export function createReview(ports: ReviewPorts) {
  const { limits, policy } = ports

  async function findDisposition({ taskId }: ExecutionContext, candidate: Candidate): Promise<RecordedDisposition | null> {
    const events = await historyOf(ports.traces, taskId)
    const dispositions = events.filter(({ name }) => name === TraceEventName.DispositionRecorded)
    const found = dispositions.map(({ runId, sequence, data }) => ({
      trace: { runId, sequence },
      disposition: TRACE_EVENT_DATA[TraceEventName.DispositionRecorded].parse(data),
    }))
    return found.find(({ disposition }) => isSame(disposition.candidate, candidate)) ?? null
  }

  async function findOutdated(refs: BeliefRef[]): Promise<BeliefRef[]> {
    const reads = await Promise.all(refs.map(ref => ports.beliefs.get(ref)))
    return refs.filter((_, index) => {
      const read = reads[index]!
      return read.status !== ReadStatus.Ok || !isCurrent(read.value)
    })
  }

  async function recordsOf({ operationId }: Candidate) {
    const [judgment, commit] = await Promise.all([ports.reader.findJudgment(operationId), ports.commits.findCommit(operationId)])
    if (judgment.status !== ReadStatus.Ok) {
      throw new OperationError(OperationErrorCode.InvalidInput, "The judgment of this candidate is not recorded")
    }
    return { recorded: judgment.value, commit: commit.status === ReadStatus.Ok ? commit.value : null }
  }

  async function decide({ candidate }: ReviewRound, records: Awaited<ReturnType<typeof recordsOf>>, context: ExecutionContext) {
    const waitMs = limits.projectionWaitMs
    // The review searches for evidence against the candidate, so it needs everything that was committed until now.
    const { watermark: minWatermark } = await ports.beliefs.snapshot()
    await tracedCall(context.trace, "projection.wait", { minWatermark, waitMs }, () =>
      ports.monitor.waitFor(minWatermark, waitMs, context.signal),
    )
    context.signal.throwIfAborted()
    const own = forRole(context)
    await ports.reviewer.review(structuredClone({ candidate, ...records }), { ...own, trace: reviewingOnly(context.trace) })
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
    return TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(start.data).invocation.actor
  }

  function again(round: number, reason: string): CandidateOutcome {
    if (round >= policy.reviews) return { state: CandidateState.Unresolved, reason: `No review is left. ${reason}` }
    return { state: CandidateState.Waiting, quietUntil: new Date(ports.clock.now().getTime() + policy.quietMs), reason }
  }

  async function perform(task: ReviewTask, context: ExecutionContext, { closing }: AttemptOptions): Promise<void> {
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
      const gone = await findOutdated(stored.dependencies)
      if (gone.length > 0) return conclude(outdated(gone))
      if (closing) throw exhausted(closing.lastFailure)
    }
    const decision = earlier ?? (await decide(task.review, records, context))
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
    const budget: RunBudget = { maxTokens: limits.tokens, maxModelCalls: limits.modelCalls, timeoutMs: limits.timeoutMs }
    const invocation = await resume(ports, { taskId, causes, actor: SKEPTIC }, budget)
    await ports.runnerFor({ taskId, claim }).run(invocation, context => perform(task, context, options), options.stop)
  }
}
export type Review = ReturnType<typeof createReview>

const isSame = (a: Candidate, b: Candidate) =>
  a.operationId === b.operationId && a.output.resultIndex === b.output.resultIndex && a.output.outputIndex === b.output.outputIndex

const namesOf = (refs: BeliefRef[]) => refs.map(beliefKey).join(", ")
// Its judgment fixed what the question rests on, so another review could change nothing. What replaced the old Beliefs is
// a Seed of its own and can lead to a new candidate.
const outdated = (refs: BeliefRef[]): CandidateOutcome => ({
  state: CandidateState.Outdated,
  reason: `It rests on ${namesOf(refs)}, which is no longer Active`,
})

// A review ends with a disposition. It proposes nothing that would need a review again.
const reviewingOnly = (trace: TraceRecorder): TraceRecorder => ({
  record: event => trace.record(event),
  async recordJudgment() {
    throw new OperationError(OperationErrorCode.Forbidden, "A review cannot record a judgment")
  },
})
