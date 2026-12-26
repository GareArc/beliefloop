import { z } from "zod"
import { ActorKind, ActorRef } from "./actor"
import { Basis, beliefKey, BeliefRef } from "./cognition/belief"
import { covers } from "./cognition/source"
import { AdmissionResult } from "./ingestion"
import {
  Classification,
  evidenceOf,
  type Judgment,
  type JudgmentRecord,
  JUDGING_ROLES,
  OutputPosition,
  outputsOf,
  OutputType,
  type ReturnedReferences,
  ReviewDelivery,
  reviewTarget,
} from "./judgment"
import type { ExecutionContext } from "./execution"
import type { Commit } from "./mutation"
import { hasDuplicates, Id, Text, Timestamp, TraceRef, type ValueOf } from "./primitives"
import type { ReadOutcome } from "./read"
import { type HumanSignal, Turn } from "./review"
import type { RecordedJudgment } from "./trace"

// The path of one finding after its judgment: a private candidate, the disposition of its reviewer, a published Ticket
// and one resolution. These are shapes and pure steps only. M7 schedules them and M6 stores them.

// One recorded question, which is a candidate until it is published. It is also the retry key of its publication.
export const Candidate = z.strictObject({ operationId: Id, output: OutputPosition })
export type Candidate = z.infer<typeof Candidate>

export const Decision = { Approve: "approve", Suppress: "suppress", Recheck: "recheck" } as const
export type Decision = ValueOf<typeof Decision>

// What a Skeptic decided about one candidate, recorded in the run of the review and apart from the judgment. It holds no
// output, so a review can never propose something to review. `recheck` means that the check was incomplete, for example
// because no search answered. It publishes nothing.
// An approval holds for the time of its reads. A premise can be retired, during the review or after it, and nothing here
// notices. Publication (#33, #59) has to check, in one step with storing the Ticket, that the adopted premises are still
// current, and has to ask for a recheck if one is not.
// `repeats` is the open Ticket that already asks what a suppressed candidate asks. Only a suppression has it.
export const Disposition = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.enum([Decision.Approve, Decision.Suppress]),
    candidate: Candidate,
    basis: Basis,
    repeats: Id.optional(),
    reads: z.array(TraceRef),
  }),
  z.strictObject({
    decision: z.literal(Decision.Recheck),
    candidate: Candidate,
    reason: Text,
    reads: z.array(TraceRef),
  }),
])
export type Disposition = z.infer<typeof Disposition>

// The trusted side of the check. `returned` gives null for a read that the reviewing run did not make. `searched` says
// whether that read was a search that was answered: it has a hit, or every index was ready and found nothing.
export type ReviewingRun = {
  actor: ActorKind
  returned: (read: TraceRef) => ReturnedReferences | null
  searched: (read: TraceRef) => boolean
}

const questionAt = (judgment: Judgment, { resultIndex, outputIndex }: OutputPosition) =>
  outputsOf(judgment, OutputType.Review).find(
    ({ position }) => position.resultIndex === resultIndex && position.outputIndex === outputIndex,
  )?.output

// Says why a disposition may not be recorded. `judgment` is what the candidate's operation recorded.
// An approval must have opened again everything that the candidate rests on, and must have looked for evidence beyond it.
export function findDispositionProblem(
  disposition: Disposition,
  judgment: Judgment | null,
  { actor, returned, searched }: ReviewingRun,
): string | null {
  if (actor !== ActorKind.Skeptic) return `${actor} cannot review a candidate`
  const { candidate, decision, reads } = disposition
  const question = judgment && questionAt(judgment, candidate.output)
  if (!question) return "names no recorded question"
  const found = reads.map(returned).filter(read => read !== null)
  if (found.length < reads.length) return "names a read that this run did not make"
  if (decision === Decision.Recheck) return null

  const opened = new Set(found.flatMap(({ beliefs }) => beliefs.map(({ ref }) => beliefKey(ref))))
  const shown = found.flatMap(({ sources }) => sources.filter(({ complete }) => complete))
  const isOpened = (ref: BeliefRef) => opened.has(beliefKey(ref))
  const isRead = ({ premise_refs, source_refs }: Basis) =>
    premise_refs.every(isOpened) &&
    source_refs.every(cited => shown.some(({ ref }) => covers(ref, cited)))
  if (!isRead(disposition.basis)) return "cites a record that none of its reads fully opened"
  if (decision === Decision.Suppress) return null
  if (disposition.repeats !== undefined) return "approves a repetition"

  const { target } = question.intent
  const isRechecked = isRead(evidenceOf(judgment, candidate.output).basis) && (!("ref" in target) || isOpened(target.ref))
  if (!isRechecked) return "approves without opening all evidence of the candidate"
  return reads.some(searched) ? null : "approves without a search that was answered"
}

export type RecordedDisposition = { trace: TraceRef; disposition: Disposition }

// One candidate to check before it is published, with what its operation recorded and committed. `related` are the open
// Tickets that share evidence with it, the only ones that it can be suppressed as a repetition of. Without them nothing is
// compared. Another private candidate is never among them: Runtime reviews related candidates one after another, so an
// earlier one has become a Ticket or has ended.
export type CandidateReview = { candidate: Candidate; recorded: RecordedJudgment; commit: Commit | null; related?: Ticket[] }

// M4's final reviewer. It records one disposition in the run of `context` and returns it. It never proposes, publishes or
// schedules anything. `recheck` says that the check was incomplete. An outage rejects, so that Runtime can retry.
export interface CandidateReviewer {
  review(input: CandidateReview, context: ExecutionContext): Promise<RecordedDisposition>
}

// The public record of one finding, frozen when it is published. It copies what the judgment and the commit fixed, so
// that nothing written later can change it. What does change stands elsewhere: the discussion, who has read it, and
// whether a Belief it cites is still Active. `tags` are the IDs bound at publication. A person never creates a Ticket.
export const Ticket = z.strictObject({
  id: Id,
  candidate: Candidate,
  proposer: ActorRef.refine(({ kind }) => JUDGING_ROLES.has(kind), "must be a role that judges"),
  target: BeliefRef,
  question: Text,
  reason: Text,
  classification: z.enum(Classification),
  delivery: z.enum(ReviewDelivery),
  basis: Basis,
  reads: z.array(TraceRef),
  // The recorded disposition that approved it. Its run names the reviewer.
  approval: TraceRef,
  tags: z.array(Id).refine(tags => !hasDuplicates(tags, tag => tag), "must not repeat a Tag"),
  publishedAt: Timestamp,
})
export type Ticket = z.infer<typeof Ticket>

export type Approved = {
  record: JudgmentRecord
  // The actor of the run that recorded the judgment. It stays the author, whoever reviewed.
  proposer: ActorRef
  // The commit of the judgment, or null if it created nothing.
  commit: Commit | null
  approval: RecordedDisposition
}

// Everything in a Ticket that the records already decide. The publisher adds the ID, the Tags and the time. Throws if
// the disposition does not approve a classified question of this judgment, because nothing may then be published.
export function ticketContent({ record, proposer, commit, approval }: Approved): Omit<Ticket, "id" | "tags" | "publishedAt"> {
  const { candidate, decision } = approval.disposition
  if (decision !== Decision.Approve) throw new RangeError("The candidate was not approved")
  if (candidate.operationId !== record.operationId) throw new RangeError("The approval is for another operation")
  if (commit && commit.operation_id !== record.operationId) throw new RangeError("The commit is of another operation")
  const question = questionAt(record, candidate.output)
  if (!question) throw new RangeError("The candidate is not a question")
  const { intent, classification } = question
  if (!classification) throw new RangeError("The question has no classification")
  return {
    candidate,
    proposer,
    target: reviewTarget(record, candidate.output, commit),
    question: intent.question,
    reason: intent.reason,
    classification,
    delivery: intent.delivery,
    ...evidenceOf(record, candidate.output),
    approval: approval.trace,
  }
}

export const PublicationStatus = { Published: "published", Outdated: "outdated" } as const
export type PublicationStatus = ValueOf<typeof PublicationStatus>

// `outdated` names the Beliefs that are no longer the Active head: a premise or the target of the candidate, or a premise
// of its approval. Nothing was stored then.
export type PublicationResult =
  | { status: typeof PublicationStatus.Published; ticket: Ticket }
  | { status: typeof PublicationStatus.Outdated; outdated: BeliefRef[] }

// M6's side of the handoff from Runtime. It checks the premises and stores the Ticket in one step that no retirement can
// come between. The candidate is the retry key: once it has a Ticket, every later call returns that Ticket, also if a
// premise was retired since or another disposition approved it again. Only an approved candidate can be handed over, so
// Runtime calls it for no other.
export interface TicketPublisher {
  publish(approved: Approved): Promise<PublicationResult>
}

const Person = ActorRef.refine(({ kind }) => kind === ActorKind.Human, "must be a person")

// One contribution to the discussion of a Ticket. The time and the members it mentions are kept for its readers, and
// `resolutionSignal` does not hand them on.
export const DiscussionTurn = Turn.extend({ createdAt: Timestamp, mentions: z.array(Person).optional() })
export type DiscussionTurn = z.infer<typeof DiscussionTurn>

// Timestamps have one fixed format, so their text sorts by time.
const isOrdered = (times: Timestamp[]) => times.every((time, index) => index === 0 || times[index - 1]! <= time)

// The one resolution of a Ticket, frozen in one step with the end of its discussion. `discussion` holds every turn,
// earliest first, and can be empty. `resolvedAt` is its cutoff: a later turn is refused, not left out. This snapshot is
// the authoritative record, whatever the Human Provider gets of it. Whether the conclusion could be processed is no part
// of it: see `ResolutionIntake`.
export const Resolution = z
  .strictObject({
    ticketId: Id,
    resolver: Person,
    conclusion: Text,
    discussion: z.array(DiscussionTurn),
    resolvedAt: Timestamp,
  })
  .refine(({ discussion, resolvedAt }) => isOrdered([...discussion.map(({ createdAt }) => createdAt), resolvedAt]), {
    path: ["discussion"],
    error: "must hold its turns in order, none after the resolution",
  })
export type Resolution = z.infer<typeof Resolution>

// How far M2 got with a resolution. `admission` is null while nothing is known. A retry can replace a failure, and none
// of it reopens the Ticket.
export const ResolutionIntake = z.strictObject({ ticketId: Id, admission: AdmissionResult.nullable() })
export type ResolutionIntake = z.infer<typeof ResolutionIntake>

// A Ticket as it stands. `resolution` and `intake` are null while it is open.
export const TicketRecord = z.strictObject({
  ticket: Ticket,
  resolution: Resolution.nullable(),
  intake: ResolutionIntake.nullable(),
})
export type TicketRecord = z.infer<typeof TicketRecord>

// What M6 offers to Trace, which links a finding with the records behind it and with what its resolution led to.
export interface TicketReader {
  get(ticketId: Id): Promise<ReadOutcome<TicketRecord>>
  // The published Tickets of one judgment, in output order. Empty if none was published.
  findByOperation(operationId: Id): Promise<TicketRecord[]>
}

// What M6 offers to Runtime for the final review.
export interface OpenTicketReader {
  // The Tickets without a resolution that are about any of these exact Beliefs or rest on one as a premise. Those that
  // share the most come first, then the oldest.
  findOpen(beliefs: BeliefRef[], limit: number): Promise<Ticket[]>
}

export const resolutionSubmissionId = (ticketId: Id): Id => `resolution-${ticketId}`

// The one submission of a resolution to the Human Provider: the question, the discussion and the conclusion as the final
// turn, which alone authorizes assertions. The submission ID follows from the Ticket, so a retry of the same snapshot is
// the same submission, and a second resolution cannot become another one.
// It is a copy for interpretation and replaces nothing in the resolution. Speaker, text and cited Beliefs of each turn go
// along, so turn `i + 1` is `discussion[i]`. Times and mentions stay behind.
export function resolutionSignal(ticket: Ticket, resolution: Resolution): HumanSignal {
  if (resolution.ticketId !== ticket.id) throw new RangeError("The resolution is of another Ticket")
  return {
    submissionId: resolutionSubmissionId(ticket.id),
    author: resolution.resolver,
    turns: [
      { speaker: ticket.proposer, text: ticket.question },
      ...resolution.discussion.map(({ speaker, text, references }) => ({ speaker, text, ...(references && { references }) })),
      { speaker: resolution.resolver, text: resolution.conclusion },
    ],
    reviewId: ticket.id,
    target: ticket.target,
  }
}
