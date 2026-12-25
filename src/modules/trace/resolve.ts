import {
  AdmissionStatus,
  type Basis,
  type Belief,
  beliefKey,
  type BeliefRef,
  type Commit,
  evidenceOf,
  type Id,
  type Judgment,
  type JudgmentRecord,
  type OutputPosition,
  OutputType,
  ReadStatus,
  resolutionSignal,
  type Review,
  type ReviewDesk,
  type SeedResult,
  SeedStatus,
  type Source,
  type SourceRef,
  type Ticket,
  type TicketReader,
  type TicketRecord,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
  type TraceRef,
  type TraceResolution,
  type TraceReuse,
  type TraceTarget,
} from "../../../contracts"
import { dataOf, productionOf } from "./links"
import type { CanonicalFacts, StoredRun, TraceStore } from "./store"

export type TraceReaderPorts = {
  store: TraceStore
  facts: CanonicalFacts
  tickets?: TicketReader
  // The operation ID under which M2 processes a submission, so that a processing without a commit can be found too.
  submissionTaskOf?: (submissionId: Id) => Id
  // Reviews of the time before Tickets.
  reviews?: Pick<ReviewDesk, "get" | "findByOperation">
}

type Asked = Pick<Review, "operationId" | "question" | "reason"> & { output: OutputPosition }

// Whether this judgment is the one that asked the published question, at the position that the finding names.
function asks({ operationId, results }: JudgmentRecord, { operationId: asked, output: position, question, reason }: Asked): boolean {
  const output = results[position.resultIndex]?.outputs[position.outputIndex]
  return (
    operationId === asked &&
    output?.type === OutputType.Review &&
    output.intent.question === question &&
    output.intent.reason === reason
  )
}

// What a resolution led to in the first place: the Beliefs of its admission.
export const admittedBy = ({ intake }: TicketRecord): BeliefRef[] =>
  intake?.admission?.status === AdmissionStatus.Admitted ? intake.admission.commit.changes.map(({ after }) => after) : []

// Each place where one recorded judgment adopted one of these exact Beliefs. The exact Belief in a recorded Basis is the
// only proof of a reuse. `published` are the Tickets of the judgment.
export function reusesIn({ runId, sequence, data }: TraceEvent, refs: BeliefRef[], published: TicketRecord[]): TraceReuse[] {
  const judgment = TRACE_EVENT_DATA[TraceEventName.JudgmentRecorded].parse(data)
  const { operationId, results } = judgment
  const adopting = (basis: Basis, resultIndex: number, outputIndex: number | null): TraceReuse[] => {
    const isHere = ({ ticket: { candidate } }: TicketRecord) =>
      candidate.output.resultIndex === resultIndex && candidate.output.outputIndex === outputIndex
    const ticketId = published.find(isHere)?.ticket.id ?? null
    return refs
      .filter(ref => basis.premise_refs.some(premise => beliefKey(premise) === beliefKey(ref)))
      .map(belief => ({ belief, judgment: { runId, sequence }, operationId, resultIndex, outputIndex, ticketId }))
  }
  return results.flatMap((result, resultIndex) => [
    ...(result.status === SeedStatus.Covered && result.basis ? adopting(result.basis, resultIndex, null) : []),
    ...[...result.outputs.keys()].flatMap(outputIndex =>
      adopting(evidenceOf(judgment, { resultIndex, outputIndex }).basis, resultIndex, outputIndex),
    ),
  ])
}

const eventKey = ({ runId, sequence }: TraceRef) => `${runId} ${sequence}`

// Walks from the target through recorded links. Each record is expanded at most once and names finitely many others, so
// the walk ends even if stored premises or causes form a cycle.
// It goes back from a result to what led to it, and from a finding on to its resolution. It never goes from a cause to the
// other work that this cause triggered, and never to a search hit that nothing adopted. Only from a Ticket as the target
// it also goes forward, by one step: to the judgments that adopted what its resolution led to.
export async function resolveTrace(ports: TraceReaderPorts, target: TraceTarget): Promise<TraceResolution> {
  const { store, facts, reviews, tickets } = ports
  const events = new Map<string, TraceEvent>()
  const beliefs = new Map<string, Belief>()
  const sources = new Map<Id, Source>()
  const commits = new Map<Id, Commit>()
  const questions = new Map<Id, Review>()
  const findings = new Map<Id, TicketRecord>()
  const reuse: TraceReuse[] = []
  const unavailable = new Map<string, TraceResolution["unavailable"][number]>()
  const missing = (reference: TraceResolution["unavailable"][number]) => {
    unavailable.set(JSON.stringify(reference), reference)
  }

  const visited = new Set<string>()
  const pending: (() => Promise<void>)[] = []
  const once = (kind: string, key: string, expand: () => Promise<void>) => {
    const visit = `${kind} ${key}`
    if (visited.has(visit)) return
    visited.add(visit)
    pending.push(expand)
  }

  const runs = new Map<Id, StoredRun | null>()
  async function load(runId: Id): Promise<StoredRun | null> {
    const run = runs.get(runId) ?? (await store.findRun(runId))
    runs.set(runId, run)
    return run
  }
  async function eventsOf(operationId: Id): Promise<TraceEvent[]> {
    const found: TraceEvent[] = []
    for (const runId of await store.runsOf(operationId)) found.push(...((await load(runId))?.events ?? []))
    return found
  }
  async function reviewsOf(operationId: Id): Promise<Review[]> {
    const found = await reviews?.findByOperation(operationId)
    return found?.status === ReadStatus.Ok ? found.value : []
  }
  const ticketsOf = async (operationId: Id) => (await tickets?.findByOperation(operationId)) ?? []

  function visitBasis({ source_refs, premise_refs }: Basis): void {
    source_refs.forEach(visitSource)
    premise_refs.forEach(visitBelief)
  }

  function visitSource(ref: SourceRef): void {
    once("source", `${ref.source_id} ${ref.locator ?? ""}`, async () => {
      const found = await facts.sources.findSource(ref.source_id)
      if (found.status === ReadStatus.Ok) sources.set(found.value.id, found.value)
      else missing(ref)
    })
  }

  function visitEvent(ref: TraceRef): void {
    once("event", eventKey(ref), async () => {
      const run = await load(ref.runId)
      if (run?.events.some(({ sequence }) => sequence === ref.sequence)) visitRun(ref.runId)
      else missing(ref)
    })
  }

  function visitRun(runId: Id): void {
    once("run", runId, async () => {
      const run = await load(runId)
      if (!run) return missing({ runId })
      const kept = new Set(run.events.map(({ sequence }) => sequence))
      for (let sequence = 0; sequence < run.recorded; sequence++) if (!kept.has(sequence)) missing({ runId, sequence })
      for (const event of run.events) {
        events.set(eventKey(event), event)
        event.links.forEach(visitEvent)
      }
      visitOperation(run.taskId)
      for (const { invocation } of dataOf(run.events, TraceEventName.RunStarted)) invocation.causes.forEach(visitOperation)
    })
  }

  // The records of one operation, without the evidence of everything that it decided. The store knows the operation of a
  // run by itself, so a run that lost events still proves that its operation happened.
  function visitOperation(operationId: Id): void {
    once("operation", operationId, async () => {
      // The commit first: a run exists before its commit, so an operation that starts in between is found by its run.
      const committed = await facts.log.findCommit(operationId)
      if (committed.status === ReadStatus.Ok) addCommit(committed.value)
      for (const review of await reviewsOf(operationId)) questions.set(review.id, review)
      for (const record of await ticketsOf(operationId)) findings.set(record.ticket.id, record)
      const attempts = await store.runsOf(operationId)
      attempts.forEach(visitRun)
      if (attempts.length === 0 && committed.status !== ReadStatus.Ok) missing({ operationId })
    })
  }

  function addCommit(commit: Commit): void {
    commits.set(commit.operation_id, commit)
    visitOperation(commit.operation_id)
    commit.causes.forEach(visitOperation)
  }

  function visitBelief(ref: BeliefRef): void {
    once("belief", beliefKey(ref), async () => {
      const found = await facts.beliefs.get(ref)
      if (found.status !== ReadStatus.Ok) return missing({ belief: ref })
      beliefs.set(beliefKey(ref), found.value.belief)
      visitBasis(found.value.belief.basis)
      if (found.value.belief.replaced_by) visitBelief(found.value.belief.replaced_by)

      const committed = await facts.log.findCommitOf(ref)
      if (committed.status !== ReadStatus.Ok) return
      const commit = committed.value
      addCommit(commit)
      const index = commit.changes.findIndex(({ after }) => beliefKey(after) === beliefKey(ref))
      const before = commit.changes[index]?.before
      if (before) visitBelief(before)
      const production = productionOf(commit, index, found.value.belief, await eventsOf(commit.operation_id))
      production?.reads.forEach(visitEvent)
      if (production?.seed) visitBelief(production.seed)

      // An answer is caused by the operation that asked. Of its questions, only those that this Belief answers matter.
      for (const cause of commit.causes) {
        for (const { id, replies } of await reviewsOf(cause)) {
          const admitted = replies.flatMap(reply => reply.admitted?.beliefs ?? [])
          if (admitted.some(belief => beliefKey(belief) === beliefKey(ref))) visitReview(id)
        }
        for (const record of await ticketsOf(cause)) {
          if (admittedBy(record).some(belief => beliefKey(belief) === beliefKey(ref))) visitTicket(record.ticket.id)
        }
      }
    })
  }

  function visitReview(reviewId: Id): void {
    once("review", reviewId, async () => {
      const found = await reviews?.get(reviewId)
      if (found?.status !== ReadStatus.Ok) return missing({ reviewId })
      const review = found.value
      questions.set(review.id, review)
      visitBelief(review.target)
      visitOperation(review.operationId)
      const named = (await load(review.judgment.runId))?.events.filter(
        ({ sequence }) => sequence === review.judgment.sequence,
      )
      const asking = dataOf(named ?? [], TraceEventName.JudgmentRecorded).find(judgment => asks(judgment, review))
      if (asking) {
        visitEvent(review.judgment)
        visitOutput(asking, review.output)
      } else missing(review.judgment)
      for (const { admitted } of review.replies) {
        admitted?.sources.forEach(visitSource)
        admitted?.beliefs.forEach(visitBelief)
      }
    })
  }

  function visitTicket(ticketId: Id): void {
    once("ticket", ticketId, async () => {
      const found = await tickets?.get(ticketId)
      if (found?.status !== ReadStatus.Ok) return missing({ ticketId })
      const record = found.value
      const { ticket, resolution, intake } = record
      findings.set(ticket.id, record)
      visitBelief(ticket.target)
      visitBasis(ticket.basis)
      ticket.reads.forEach(visitEvent)
      visitEvent(ticket.approval)
      await visitQuestion(ticket)
      for (const { references = [] } of resolution?.discussion ?? []) references.forEach(visitBelief)
      const processing = resolution && ports.submissionTaskOf?.(resolutionSignal(ticket, resolution).submissionId)
      if (processing && (await store.runsOf(processing)).length > 0) visitOperation(processing)
      if (intake?.admission?.status !== AdmissionStatus.Admitted) return
      const { commit, sources: captures } = intake.admission
      visitOperation(commit.operation_id)
      captures.forEach(visitSource)
      admittedBy(record).forEach(visitBelief)
    })
  }

  // The judgment that asked, with the evidence of this one question. The Ticket repeats the evidence, so the way to the
  // sources stays open even if the judgment is lost.
  async function visitQuestion({ candidate: { operationId, output }, question, reason }: Ticket): Promise<void> {
    visitOperation(operationId)
    const asking = dataOf(await eventsOf(operationId), TraceEventName.JudgmentRecorded).find(judgment =>
      asks(judgment, { operationId, output, question, reason }),
    )
    const recorded = await store.findJudgment(operationId)
    if (!asking || !recorded) return missing({ operationId })
    visitEvent({ runId: recorded.runId, sequence: recorded.sequence })
    visitOutput(asking, output)
  }

  async function visitReuse(ticketId: Id): Promise<void> {
    const source = findings.get(ticketId)
    const refs = source ? admittedBy(source) : []
    for (const event of await store.findJudgmentsNaming([...new Set(refs.map(({ belief_id }) => belief_id))])) {
      const [judgment] = dataOf([event], TraceEventName.JudgmentRecorded)
      for (const found of reusesIn(event, refs, await ticketsOf(judgment!.operationId))) {
        reuse.push(found)
        visitEvent(found.judgment)
        const { resultIndex, outputIndex } = found
        if (outputIndex === null) visitDecision(judgment!.results[resultIndex]!)
        else visitOutput(judgment!, { resultIndex, outputIndex })
      }
    }
  }

  // The Seed of a result, and what a decision without outputs rests on.
  function visitDecision(result: SeedResult): void {
    visitBelief(result.seed)
    if (result.status !== SeedStatus.Covered) return
    if (result.basis) visitBasis(result.basis)
    result.reads?.forEach(visitEvent)
  }

  function visitOutput(judgment: Judgment, position: OutputPosition): void {
    const result = judgment.results[position.resultIndex]
    const output = result?.outputs[position.outputIndex]
    if (!output) return
    visitBelief(result.seed)
    const { basis, reads } = evidenceOf(judgment, position)
    visitBasis(basis)
    reads.forEach(visitEvent)
    if (output.type === OutputType.Review && "ref" in output.intent.target) visitBelief(output.intent.target.ref)
  }

  // Everything that an operation decided and produced, whichever attempt did it.
  async function visitOutcome(operationId: Id): Promise<void> {
    const recorded = await eventsOf(operationId)
    for (const judgment of dataOf(recorded, TraceEventName.JudgmentRecorded)) {
      for (const [resultIndex, result] of judgment.results.entries()) {
        visitDecision(result)
        for (const outputIndex of result.outputs.keys()) visitOutput(judgment, { resultIndex, outputIndex })
      }
    }
    for (const { changes } of dataOf(recorded, TraceEventName.MaintenanceRecorded)) {
      for (const { mutation, reads } of changes) {
        reads.forEach(visitEvent)
        if ("target" in mutation) visitBelief(mutation.target)
        if ("draft" in mutation) visitBasis(mutation.draft.basis)
        if ("replacement" in mutation && mutation.replacement && "ref" in mutation.replacement) visitBelief(mutation.replacement.ref)
      }
    }
    for (const disposition of dataOf(recorded, TraceEventName.DispositionRecorded)) {
      visitOperation(disposition.candidate.operationId)
      if ("basis" in disposition) visitBasis(disposition.basis)
      disposition.reads.forEach(visitEvent)
    }
    const committed = await facts.log.findCommit(operationId)
    if (committed.status === ReadStatus.Ok) committed.value.changes.forEach(({ after }) => visitBelief(after))
    for (const { id } of await reviewsOf(operationId)) visitReview(id)
    for (const { ticket } of await ticketsOf(operationId)) visitTicket(ticket.id)
  }

  if ("reviewId" in target) visitReview(target.reviewId)
  else if ("ticketId" in target) {
    visitTicket(target.ticketId)
    pending.push(() => visitReuse(target.ticketId))
  }
  else if ("belief" in target) visitBelief(target.belief)
  else {
    visitRun(target.runId)
    const run = await load(target.runId)
    if (run) await visitOutcome(run.taskId)
  }
  for (const expand of pending) await expand()

  return {
    events: [...events.values()],
    beliefs: [...beliefs.values()],
    sources: [...sources.values()],
    commits: [...commits.values()],
    reviews: [...questions.values()],
    tickets: [...findings.values()],
    reuse,
    unavailable: [...unavailable.values()],
  }
}
