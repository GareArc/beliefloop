import { AdmissionStatus, beliefKey, type Id, ReadStatus, refOf, resolutionSignal, type SourceRef, type Ticket, type TicketRecord } from "../../../contracts"
import { ApiError, ApiErrorCode, type EXPLORER_OPERATIONS, type HandlerInput, type Handlers, IntakeState, NOT_SHOWN, type Provenance, ShortenedList } from "../../../contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import { humanTaskIdOf, operationNamedBy, sourceIdOf } from "../../modules/ingestion"
import type { Interaction } from "../../modules/interaction"
import type { DeliveryKey, Processing, Sources } from "../../modules/sources"
import { runRecord, type TraceCatalog, type TraceStore } from "../../modules/trace"
import { lastFailureOf, shownFailure } from "../failures"
import { type FindingViews, processingStateOf } from "../findings"
import type { BeliefViews } from "./beliefs"
import { type ImpactReader, shownBeliefs } from "./impact"
import { attemptOf, usageOf } from "./judgments"

export type ProvenancePorts = {
  catalog: Pick<BeliefCatalog, "sourcesOf" | "citationsOf" | "commitsOf">
  traces: Pick<TraceCatalog, "eventsOf"> & Pick<TraceStore, "runsOf">
  interaction: Pick<Interaction, "inspect" | "findByOperations" | "citing">
  captures: Pick<Sources, "recordOf" | "repository" | "pullRequests" | "documents">
  findings: Pick<FindingViews, "named">
  views: Pick<BeliefViews, "summaries" | "sources">
  impactOf: ImpactReader
}

type Query = HandlerInput<(typeof EXPLORER_OPERATIONS)["getProvenance"]>["query"]
type Subject = { sourceId: Id } | { ticketId: Id } | DeliveryKey
type Reading = Pick<Provenance, "record" | "processing" | "operationId">

const missing = (what: string) => new ApiError(ApiErrorCode.NotFound, `There is no such ${what}`)

function subjectOf({ sourceId, repository, number, document, version, ticketId }: Query): Subject {
  const named: Subject[] = [
    ...(sourceId !== undefined ? [{ sourceId }] : []),
    ...(repository !== undefined && number !== undefined ? [{ repository, number }] : []),
    ...(document !== undefined && version !== undefined ? [{ document, version }] : []),
    ...(ticketId !== undefined ? [{ ticketId }] : []),
  ]
  const isHalf = (repository === undefined) !== (number === undefined) || (document === undefined) !== (version === undefined)
  if (named.length === 1 && !isHalf) return named[0]!
  throw new ApiError(ApiErrorCode.InvalidInput, "Name exactly one: `sourceId`, `repository` with `number`, `document` with `version`, or `ticketId`")
}

// The operation that reads the conclusion of this Ticket. Null while it is open.
const conclusionOf = ({ ticket, resolution }: TicketRecord): Id | null => resolution && humanTaskIdOf(resolutionSignal(ticket, resolution).submissionId)

// One thing that was read, from its attempts to what rests on it. What cites its capture stands apart from what only
// follows from that. Every number is of the reading itself, because later work can serve several records at once.
export function createProvenance({ catalog, traces, interaction, captures, findings, views, impactOf }: ProvenancePorts): Handlers<typeof EXPLORER_OPERATIONS>["getProvenance"] {
  const processingOf = ({ state, attempts, failure, settledAt }: Processing) => ({ state, attempts, failure: shownFailure(failure), settledAt })

  async function readDelivery(key: DeliveryKey): Promise<Reading> {
    if ("repository" in key) {
      const repository = await captures.repository(key.repository)
      const [found] = repository ? await captures.pullRequests(repository.repository, { number: key.number }) : []
      if (!repository || !found) throw missing("pull request")
      return { record: { repository: repository.repository, number: key.number }, processing: processingOf(found.processing), operationId: found.processing.operationId }
    }
    const [document] = await captures.documents(key.document)
    const found = document?.versions.find(({ version }) => version === key.version)
    if (!document || !found) throw missing("document version")
    return { record: { document: document.name, version: key.version }, processing: processingOf(found.processing), operationId: found.processing.operationId }
  }

  async function readConclusion(ticketId: Id, viewerId: Id): Promise<Reading> {
    const read = await interaction.inspect(ticketId, viewerId)
    if (read.status !== ReadStatus.Ok) throw missing("Ticket")
    const { intake, processing } = read.value
    if (!intake || !processing) return { record: { ticketId }, processing: null, operationId: null }
    const { attempts, lastFailure, settledAt } = processing
    // An earlier failure of a conclusion that was admitted in the end says nothing about it now.
    const isOver = intake.admission?.status === AdmissionStatus.Admitted || intake.admission?.status === AdmissionStatus.Empty
    const failure = isOver ? null : lastFailureOf(intake.admission, lastFailure)
    return { record: { ticketId }, processing: { state: processingStateOf(intake), attempts, failure, settledAt }, operationId: conclusionOf(read.value) }
  }

  // From a capture back to what was read. The name of a capture alone proves nothing, so the commit of its operation or
  // the record itself has to confirm it.
  async function readCapture(sourceId: Id, viewerId: Id): Promise<Reading> {
    const [source] = await catalog.sourcesOf([sourceId])
    if (!source) throw missing("source")
    const key = await captures.recordOf(source)
    if (key) return readDelivery(key)
    const named = operationNamedBy(sourceId)
    const [entry] = named === null ? [] : await catalog.commitsOf([named])
    if (!entry) return { record: null, processing: null, operationId: null }
    const { operation_id: operationId, causes } = entry.commit
    const asked = causes.length === 0 ? [] : await interaction.findByOperations(causes)
    const concluded = asked.find(record => conclusionOf(record) === operationId)
    return concluded ? readConclusion(concluded.ticket.id, viewerId) : { record: null, processing: null, operationId }
  }

  async function read(subject: Subject, viewerId: Id): Promise<Reading & { sourceId: Id | null }> {
    if ("sourceId" in subject) return { ...(await readCapture(subject.sourceId, viewerId)), sourceId: subject.sourceId }
    const reading = await ("ticketId" in subject ? readConclusion(subject.ticketId, viewerId) : readDelivery(subject))
    // Nothing but an admission stores a capture.
    return { ...reading, sourceId: reading.processing?.state === IntakeState.Admitted && reading.operationId ? sourceIdOf(reading.operationId) : null }
  }

  async function attemptsAt(operationId: Id | null) {
    const runIds = operationId ? await traces.runsOf(operationId) : []
    const events = runIds.length === 0 ? [] : await traces.eventsOf(runIds)
    const byRun = Map.groupBy(events, ({ runId }) => runId)
    const read = runIds.map(runId => {
      const own = byRun.get(runId) ?? []
      const run = runRecord(own)
      // A run numbers its events from zero, so a gap proves a loss.
      return { runId, attempt: run && attemptOf(run, own), isWhole: run !== null && own.every(({ sequence }, index) => sequence === index) }
    })
    return { attempts: read.flatMap(({ attempt }) => attempt ?? []), usage: usageOf(events), partial: read.filter(({ isWhole }) => !isWhole).map(({ runId }) => runId), hasRuns: runIds.length > 0 }
  }

  // What cites the capture itself: one entry for each Belief, with all of its citations.
  async function citing(sourceId: Id | null, operationId: Id | null, limit: number) {
    if (sourceId === null) return { beliefs: [], roots: [], isCut: false }
    // One more than there is room for tells whether there are more.
    const [citations, entries] = await Promise.all([catalog.citationsOf(sourceId, limit + 1), catalog.commitsOf(operationId ? [operationId] : [])])
    const created = new Set(entries.flatMap(({ commit }) => commit.changes.map(({ belief }) => belief.belief_id)))
    const all = [...Map.groupBy(citations, ({ belief }) => belief.id)]
    const cited = all.slice(0, limit).map(([, own]) => ({ belief: own[0]!.belief, citations: own.map(({ ref }): SourceRef => ref) }))
    const shown = await views.summaries(cited.map(({ belief }) => belief))
    return {
      beliefs: cited.map(({ belief, citations }, index) => ({ ref: refOf(belief), belief: shown[index]!, citations, isAdmitted: created.has(belief.id) })),
      // A record can rest on any of them, also on one that was retired since.
      roots: cited.map(({ belief }) => refOf(belief)),
      isCut: all.length > limit,
    }
  }

  return async ({ query, viewerId }) => {
    const { record, processing, operationId: named, sourceId } = await read(subjectOf(query), viewerId)
    const [{ attempts, usage, partial, hasRuns }, { beliefs, roots, isCut }, captured] = await Promise.all([
      attemptsAt(named),
      citing(sourceId, named, query.nodes),
      sourceId === null ? [] : views.sources([{ source_id: sourceId }]),
    ])
    const [adoptingIds, impact] = await Promise.all([sourceId === null ? [] : interaction.citing(roots, [sourceId], query.nodes + 1), impactOf(roots, query.nodes, viewerId)])
    const adopting = await findings.named(adoptingIds.slice(0, query.nodes), viewerId)
    const isRoot = new Set(roots.map(beliefKey))
    // By what the Ticket says and not by the list, which a limit can shorten.
    const isDirect = ({ target, basis }: Ticket) => [target, ...basis.premise_refs].some(ref => isRoot.has(beliefKey(ref))) || basis.source_refs.some(({ source_id }) => source_id === sourceId)
    const capture = captured[0]?.source ? captured[0] : null
    const isWaiting = processing?.state === IntakeState.Pending
    // The ID of a conclusion is fixed before anybody reads it, and says nothing until then.
    const operationId = isWaiting && !hasRuns ? null : named
    return {
      record,
      processing,
      operationId,
      attempts,
      capture,
      direct: {
        beliefs,
        tickets: adopting.map(({ ticket, finding }) => ({
          finding,
          via: [...new Map([ticket.target, ...ticket.basis.premise_refs].map(ref => [beliefKey(ref), ref])).values()].filter(ref => isRoot.has(beliefKey(ref))),
        })),
        omitted: [...(isCut ? [ShortenedList.Beliefs] : []), ...(adoptingIds.length > query.nodes ? [ShortenedList.Tickets] : [])],
      },
      downstream: {
        beliefs: await shownBeliefs(views, impact.beliefs),
        tickets: impact.tickets.filter(({ ticket }) => !isDirect(ticket)).map(({ finding, via }) => ({ finding, via })),
        unlisted: impact.unlisted,
        omitted: impact.omitted,
        isComplete: impact.omitted.length === 0 && !isCut,
      },
      usage,
      missing: [
        ...(sourceId !== null && !capture ? [{ what: "source", id: sourceId }] : []),
        ...(operationId && !hasRuns ? [{ what: "trace", id: operationId }] : []),
        ...partial.map(id => ({ what: "run", id })),
      ],
      notShown: NOT_SHOWN,
    }
  }
}
