import { type Belief, beliefKey, type BeliefRead, type BeliefRef, type CallScope, type CanonicalReader, type CognitiveRead, isAnswered, isCurrent, OperationError, OperationErrorCode, type ReadOutcome, ReadStatus, type SourceRef, type TicketRecord } from "../../../contracts"
import type { Citation, CitedRecord, PublishedTickets } from "./ports"

export type EvidencePorts = { read: Pick<CognitiveRead, "search"> & CanonicalReader; tickets: PublishedTickets }
// What the model sees of one record. Its `number` is what the answer can cite.
export type Shown = { number: number } & Record<string, unknown>
export type Found = { found: Shown[]; note?: string }

const MAX_ITEMS = 30
const OPENED_HITS = 8
const TICKETS_PER_SEARCH = 6
const MAX_QUERY_CHARS = 1000
const MAX_FIELD_CHARS = 1000
const MAX_SOURCE_BYTES = 4000
const REFS_PER_BELIEF = 6

const NOTHING = "No record was found. That does not prove that there is none."
const NOT_SEARCHED = "The search could not answer. That says nothing about what is recorded."
const FULL = "No more records can be opened for this answer."

// These end the answer. Any other failure of a search only means that it found nothing out.
const ENDING: ReadonlySet<OperationErrorCode> = new Set([OperationErrorCode.Paused, OperationErrorCode.Cancelled])

const short = (text: string, limit = MAX_FIELD_CHARS) => (text.length > limit ? `${text.slice(0, limit).toWellFormed()} …` : text)
const keyOf = (record: CitedRecord) =>
  record.kind === "ticket" ? `ticket:${record.ticketId}` : record.kind === "belief" ? `belief:${beliefKey(record.belief)}` : `source:${record.source.source_id}#${record.source.locator ?? ""}`

// Everything that one answer was shown. The server numbers each record when it opens it, so a number always means an exact
// record that exists and that every member may read. A record that is only named, as the source of a Belief, gets a handle.
// The model can open that and nothing else: it cannot name a record by itself.
export function createEvidence({ read, tickets }: EvidencePorts, scope: CallScope) {
  const items = new Map<string, Citation & { shown: Shown }>()
  const handles = new Map<string, CitedRecord>()
  const notes = new Set<string>()

  function handleOf(record: CitedRecord): string {
    const known = [...handles].find(([, other]) => keyOf(other) === keyOf(record))?.[0]
    if (known) return known
    const handle = `r${handles.size + 1}`
    handles.set(handle, record)
    return handle
  }

  function add(record: CitedRecord, title: string, excerpt: string | null, content: () => Record<string, unknown>): Shown | null {
    const known = items.get(keyOf(record))
    if (known) return known.shown
    if (items.size >= MAX_ITEMS) {
      notes.add(FULL)
      return null
    }
    const number = items.size + 1
    const shown = { number, kind: record.kind, ...content() }
    items.set(keyOf(record), { number, record, title, excerpt, shown })
    return shown
  }

  const addBelief = (ref: BeliefRef, found: ReadOutcome<BeliefRead>): Shown | null =>
    found.status === ReadStatus.Ok ? add({ kind: "belief", belief: ref }, found.value.belief.claim, null, () => describe(found.value.belief, isCurrent(found.value))) : null

  function describe({ claim, subject, aspect, scope: where, kind, confidence, basis, retirement_reason, replaced_by, recorded_at }: Belief, isActive: boolean) {
    const sources = basis.source_refs.slice(0, REFS_PER_BELIEF).map(source => handleOf({ kind: "source", source }))
    const premises = basis.premise_refs.slice(0, REFS_PER_BELIEF).map(belief => handleOf({ kind: "belief", belief }))
    return {
      claim: short(claim),
      subject: short(subject),
      aspect: short(aspect),
      scope: short(where),
      // An inference is what the system concluded, and nobody stated it.
      basis: kind,
      confidence,
      recordedAt: recorded_at,
      state: isActive ? "holds" : "no longer holds",
      ...(retirement_reason && { retiredBecause: short(retirement_reason) }),
      ...(replaced_by && { replacedBy: handleOf({ kind: "belief", belief: replaced_by }) }),
      sources,
      premises,
    }
  }

  async function openSource(ref: SourceRef): Promise<Shown | null> {
    const found = await read.readSource(ref, { maxBytes: MAX_SOURCE_BYTES })
    if (found.status !== ReadStatus.Ok || !found.value.source.media_type.startsWith("text/")) return null
    const { source, bytes, complete } = found.value
    // A cut can fall into the middle of a character.
    const text = new TextDecoder().decode(bytes, { stream: !complete }).replaceAll("\u0000", "")
    const excerpt = text.trim() === "" ? null : short(text.trim())
    const { location, version } = source.origin
    return add({ kind: "source", source: ref }, location, excerpt, () => ({ location, version, lines: ref.locator, capturedAt: source.captured_at, text: text.toWellFormed(), isWhole: complete }))
  }

  function addTicket({ ticket, resolution }: TicketRecord): Shown | null {
    const { id, question, reason, classification, publishedAt, target } = ticket
    return add({ kind: "ticket", ticketId: id }, question, resolution && short(resolution.conclusion), () => ({
      question: short(question),
      reason: short(reason),
      classification,
      publishedAt,
      about: handleOf({ kind: "belief", belief: target }),
      state: resolution ? "resolved" : "open, nobody has answered it yet",
      ...(resolution && { conclusion: short(resolution.conclusion), resolvedAt: resolution.resolvedAt }),
    }))
  }

  const result = (shown: (Shown | null)[], note = NOTHING): Found => {
    const found = shown.filter(item => item !== null)
    return found.length > 0 ? { found } : { found, note }
  }
  const queryOf = (text: string) => text.slice(0, MAX_QUERY_CHARS).toWellFormed()

  return {
    async search(text: string): Promise<Found> {
      try {
        const searched = await read.search({ text: queryOf(text), limit: OPENED_HITS }, scope)
        const { hits } = searched
        const beliefs = await Promise.all(hits.map(ref => read.get(ref)))
        const related = hits.length > 0 ? await tickets.about(hits, TICKETS_PER_SEARCH) : []
        const isReady = isAnswered(searched)
        if (!isReady) notes.add(NOT_SEARCHED)
        return result([...beliefs.map((found, index) => addBelief(hits[index]!, found)), ...related.map(addTicket)], isReady ? NOTHING : NOT_SEARCHED)
      } catch (error) {
        if (scope.signal?.aborted || !(error instanceof OperationError) || ENDING.has(error.code)) throw error
        notes.add(NOT_SEARCHED)
        return result([], NOT_SEARCHED)
      }
    },
    async searchTickets(text: string): Promise<Found> {
      return result((await tickets.search(queryOf(text), TICKETS_PER_SEARCH)).map(addTicket))
    },
    async open(handle: string): Promise<Found> {
      const record = handles.get(handle)
      if (!record || record.kind === "ticket") return { found: [], note: "There is no such record. Use a handle that another record shows." }
      return result([record.kind === "belief" ? addBelief(record.belief, await read.get(record.belief)) : await openSource(record.source)], "This record cannot be shown.")
    },
    shown: () => [...items.values()].map(({ shown }) => shown),
    notes: () => [...notes],
    citation(number: number): Citation | null {
      const item = [...items.values()][number - 1]
      return item ? { number, record: item.record, title: item.title, excerpt: item.excerpt } : null
    },
  }
}
export type Evidence = ReturnType<typeof createEvidence>
