import {
  beliefKey,
  type BeliefRef,
  BeliefState,
  type Approved,
  type Candidate,
  type CandidateReview,
  type CandidateReviewer,
  type CanonicalReader,
  type CognitiveRead,
  Decision,
  type Disposition,
  evidenceOf,
  type ExecutionContext,
  type Id,
  type OpenTicketReader,
  type PublicationResult,
  PublicationStatus,
  type ReadOutcome,
  ReadStatus,
  type RecordedDisposition,
  type Resolution,
  type ResolutionIntake,
  reviewTarget,
  type Ticket,
  ticketContent,
  type TicketPublisher,
  type TicketReader,
  type TicketRecord,
  TraceEventName,
  type TraceRef,
} from "@beliefloop/contracts"
import { traceReads } from "./execution"

const TIME = "2026-01-01T00:00:00.000Z"

// SIMULATED. Follows the rules of the port in memory: one Ticket per candidate, and none on a premise that is no longer
// Active. It proves nothing about the transaction that the real publisher needs.
export class RecordingTickets implements TicketPublisher, TicketReader, OpenTicketReader {
  // Every candidate that was handed over, repetitions included.
  readonly handed: Candidate[] = []
  private readonly records = new Map<Id, TicketRecord>()

  constructor(public beliefs?: Pick<CanonicalReader, "get">) {}

  async publish(approved: Approved): Promise<PublicationResult> {
    const content = ticketContent(approved)
    const { operationId, output } = content.candidate
    this.handed.push(content.candidate)
    const id = `T-${operationId}-${output.resultIndex}-${output.outputIndex}`
    const earlier = this.records.get(id)
    if (earlier) return { status: PublicationStatus.Published, ticket: earlier.ticket }
    const { disposition } = approved.approval
    const approval = "basis" in disposition ? disposition.basis.premise_refs : []
    const outdated = await this.outdated([...content.basis.premise_refs, content.target, ...approval])
    if (outdated.length > 0) return { status: PublicationStatus.Outdated, outdated }
    const ticket = { id, ...content, tags: [], publishedAt: TIME }
    this.records.set(id, { ticket, resolution: null, intake: null })
    return { status: PublicationStatus.Published, ticket }
  }

  resolve(resolution: Resolution, intake: ResolutionIntake): void {
    this.records.set(resolution.ticketId, { ticket: this.records.get(resolution.ticketId)!.ticket, resolution, intake })
  }

  async get(ticketId: Id): Promise<ReadOutcome<TicketRecord>> {
    const value = this.records.get(ticketId)
    return value ? { status: ReadStatus.Ok, value } : { status: ReadStatus.NotFound }
  }

  async findByOperation(operationId: Id): Promise<TicketRecord[]> {
    return this.all().filter(({ ticket }) => ticket.candidate.operationId === operationId)
  }

  async findOpen(beliefs: BeliefRef[], limit: number): Promise<Ticket[]> {
    const wanted = new Set(beliefs.map(beliefKey))
    const sharedBy = ({ basis, target }: Ticket) => new Set([...basis.premise_refs, target].map(beliefKey)).intersection(wanted).size
    const open = this.all().flatMap(({ ticket, resolution }) => (resolution || sharedBy(ticket) === 0 ? [] : [ticket]))
    return open.toSorted((a, b) => sharedBy(b) - sharedBy(a)).slice(0, limit)
  }

  all(): TicketRecord[] {
    return [...this.records.values()]
  }

  private async outdated(refs: BeliefRef[]): Promise<BeliefRef[]> {
    const distinct = [...new Map(refs.map(ref => [beliefKey(ref), ref])).values()]
    const reads = await Promise.all(distinct.map(ref => this.beliefs!.get(ref)))
    return distinct.filter((_, index) => {
      const read = reads[index]!
      return read.status !== ReadStatus.Ok || read.value.state === BeliefState.Retired
    })
  }
}

export type Decide = (input: CandidateReview, reads: TraceRef[]) => Disposition

export const approve: Decide = ({ candidate, recorded }, reads) => {
  const { premise_refs } = evidenceOf(recorded.record, candidate.output).basis
  const basis = { source_refs: [], premise_refs, reason: "Simulated: nothing contradicts it" }
  return { decision: Decision.Approve, candidate, basis, reads }
}
export const suppress: Decide = (input, reads) => {
  const { candidate, basis } = approve(input, reads) as Extract<Disposition, { basis: unknown }>
  return { decision: Decision.Suppress, candidate, basis: { ...basis, reason: "Simulated: it is explained" }, reads }
}
export const recheck: Decide = ({ candidate }, reads) => ({ decision: Decision.Recheck, candidate, reason: "Simulated: incomplete", reads })

// `alsoOpens` names Beliefs beside the evidence of the candidate.
export type ReviewerOptions = { decide?: Decide; alsoOpens?: () => BeliefRef[] }

// SIMULATED. Opens the evidence of the candidate again, searches once, calls `ask` and records what `decide` says.
export const simulatedReviewer = (
  read: CognitiveRead,
  { decide = approve, alsoOpens = () => [], ask = async () => {} }: ReviewerOptions & { ask?: (context: ExecutionContext) => Promise<unknown> } = {},
): CandidateReviewer => ({
  async review(input, context): Promise<RecordedDisposition> {
    const { candidate, recorded, commit } = input
    const traced = traceReads(read, context)
    const { premise_refs } = evidenceOf(recorded.record, candidate.output).basis
    const refs = [...premise_refs, reviewTarget(recorded.record, candidate.output, commit), ...alsoOpens()]
    const reads = [(await traced.search({ text: "Simulated search against the candidate" })).trace]
    for (const ref of refs) reads.push((await traced.get(ref)).trace)
    await ask(context)
    const disposition = decide(input, reads)
    return { trace: await context.trace.record({ name: TraceEventName.DispositionRecorded, data: disposition }), disposition }
  },
})
