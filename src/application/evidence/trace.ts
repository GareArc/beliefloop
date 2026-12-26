import {
  type Belief,
  type BeliefRef,
  beliefKey,
  Decision,
  type Id,
  JudgmentRecord,
  OutputType,
  ReadStatus,
  SeedStatus,
  type SourceRef,
  TraceEventName,
  type TraceRef,
} from "../../../contracts"
import { ApiError, ApiErrorCode, displayId, DisplayKind, type EvidenceNode, type ReuseView, type TicketTrace } from "../../../contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import { admittedBy, dataOf, observationsIn, reusesIn, runRecord, type TraceCatalog, type TraceStore } from "../../modules/trace"
import type { BeliefViews } from "./beliefs"
import { usageOf } from "./judgments"

export type TicketTracePorts = {
  traces: Pick<TraceCatalog, "eventsOf"> & Pick<TraceStore, "runsOf" | "findJudgment" | "findJudgmentsNaming">
  catalog: Pick<BeliefCatalog, "named">
  interaction: Pick<Interaction, "get" | "findByOperations">
  views: BeliefViews
}

// Every premise down to the last one, each once and level by level, so that a shared one costs nothing more. `belief` is
// null for one that cannot be found. The way ends before those in `except`.
export async function evidenceFrom(catalog: Pick<BeliefCatalog, "named">, roots: BeliefRef[], except: BeliefRef[] = []): Promise<{ ref: BeliefRef; belief: Belief | null }[]> {
  const nodes = new Map<string, { ref: BeliefRef; belief: Belief | null }>()
  const isLeftOut = new Set(except.map(beliefKey))
  const next = (refs: BeliefRef[]) => distinctRefs(refs).filter(ref => !nodes.has(beliefKey(ref)) && !isLeftOut.has(beliefKey(ref)))
  let level = next(roots)
  while (level.length > 0) {
    const found = new Map((await catalog.named(level.map(beliefKey))).map(belief => [belief.id, belief]))
    for (const ref of level) nodes.set(beliefKey(ref), { ref, belief: found.get(beliefKey(ref)) ?? null })
    level = next([...found.values()].flatMap(({ basis }) => basis.premise_refs))
  }
  return [...nodes.values()]
}

// The evidence of one published finding. It goes only along what the Ticket itself adopted, so nothing else that the same
// analysis asked or decided can come in.
export function createTicketTrace({ traces, catalog, interaction, views }: TicketTracePorts) {
  // The later judgments that adopted what the resolution led to. A question that was withheld is left out, also if it
  // would be the only proof.
  async function reusesOf(refs: BeliefRef[]): Promise<ReuseView[]> {
    const events = await traces.findJudgmentsNaming([...new Set(refs.map(({ belief_id }) => belief_id))])
    const judged = events.map(event => ({ event, record: JudgmentRecord.parse(event.data) }))
    const published = Map.groupBy(
      judged.length === 0 ? [] : await interaction.findByOperations(judged.map(({ record }) => record.operationId)),
      ({ ticket }) => ticket.candidate.operationId,
    )
    const found = judged.flatMap(({ event, record }) =>
      reusesIn(event, refs, published.get(record.operationId) ?? []).flatMap(({ outputIndex, ...reuse }) => {
        const result = record.results[reuse.resultIndex]!
        if (outputIndex !== null && result.outputs[outputIndex]!.type === OutputType.Review && !reuse.ticketId) return []
        const assessment = (outputIndex === null && result.status === SeedStatus.Covered && result.assessment) || null
        return [{ reuse, seed: result.seed, recordedAt: event.timestamp, assessment }]
      }),
    )
    const claims = new Map((await catalog.named(found.map(({ seed }) => beliefKey(seed)))).map(({ id, claim }) => [id, claim]))
    return found.map(({ reuse, seed, recordedAt, assessment }) => ({
      ...reuse,
      judgmentDisplayId: displayId(DisplayKind.Judgment, reuse.operationId),
      headline: claims.get(beliefKey(seed)) ?? null,
      recordedAt,
      assessment,
    }))
  }

  return async (ticketId: Id): Promise<TicketTrace> => {
    const read = await interaction.get(ticketId)
    if (read.status !== ReadStatus.Ok) throw new ApiError(ApiErrorCode.NotFound, "There is no such Ticket")
    const { ticket } = read.value
    const { operationId } = ticket.candidate
    const roots = distinctRefs([ticket.target, ...ticket.basis.premise_refs])
    const [evidence, judgment, attempts, reuse] = await Promise.all([
      evidenceFrom(catalog, roots),
      traces.findJudgment(operationId),
      traces.runsOf(operationId),
      reusesOf(admittedBy(read.value)),
    ])
    const events = await traces.eventsOf([...attempts, ticket.approval.runId])
    const reviewing = events.filter(({ runId }) => runId === ticket.approval.runId)
    const approval = reviewing.find(({ sequence }) => sequence === ticket.approval.sequence)
    const [disposition] = approval ? dataOf([approval], TraceEventName.DispositionRecorded) : []

    const cited: SourceRef[] = [...ticket.basis.source_refs, ...evidence.flatMap(({ belief }) => belief?.basis.source_refs ?? [])]
    const [beliefs, sources] = await Promise.all([views.cited(evidence.map(({ ref }) => ref)), views.sources(cited)])
    // What the finding and its approval saw, by the reads that they name themselves.
    const named = new Set([...ticket.reads, ...(disposition?.reads ?? [])].map(eventKey))
    const observed = observationsIn(events.filter(event => named.has(eventKey(event))))
    const nodes = evidence.map(({ ref, belief }, index): EvidenceNode => ({ ref, belief: beliefs[index]!.belief, observed: observed.get(beliefKey(ref)) ?? null, premises: belief?.basis.premise_refs ?? [], sources: belief?.basis.source_refs ?? [] }))
    const lostSources = new Set(sources.filter(({ source }) => !source).map(({ ref }) => ref.source_id))
    return {
      ticketId,
      roots,
      nodes,
      sources,
      proposal: { operationId, runId: judgment?.runId ?? null, actor: ticket.proposer },
      review: {
        runId: ticket.approval.runId,
        actor: runRecord(reviewing)?.actor ?? null,
        at: approval?.timestamp ?? null,
        reason: disposition?.decision === Decision.Approve ? disposition.basis.reason : null,
      },
      reuse,
      usage: usageOf(events),
      missing: [
        ...nodes.filter(({ belief }) => !belief).map(({ ref }) => ({ what: "belief", id: beliefKey(ref) })),
        ...[...lostSources].map(id => ({ what: "source", id })),
        ...(judgment ? [] : [{ what: "judgment", id: operationId }]),
        ...(disposition ? [] : [{ what: "review", id: ticket.approval.runId }]),
      ],
    }
  }
}

const eventKey = ({ runId, sequence }: TraceRef) => `${runId} ${sequence}`

export const distinctRefs = (refs: BeliefRef[]): BeliefRef[] => [...new Map(refs.map(ref => [beliefKey(ref), ref])).values()]
