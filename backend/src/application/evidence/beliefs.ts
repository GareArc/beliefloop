import { type Belief, type BeliefRef, beliefKey, BeliefState, type CanonicalReader, type Id, parseLocator, ReadStatus, refOf, type Retirement, type SourceRef } from "@beliefloop/contracts"
import {
  ApiError,
  ApiErrorCode,
  type BeliefDetail,
  type BeliefSummary,
  type CitedBelief,
  type CitedSource,
  displayId,
  DisplayKind,
  type EVIDENCE_OPERATIONS,
  type EXPLORER_OPERATIONS,
  type Handlers,
  type Origin,
  type SourceFragment,
} from "@beliefloop/contracts/http"
import type { BeliefCatalog, CommitLog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import type { CaptureSubject, Sources } from "../../modules/sources"
import { admittedBy } from "../../modules/trace"
import type { FindingViews } from "../findings"

// How every service shows Beliefs and captures.
export type BeliefViews = {
  // In the order of the list.
  summaries(beliefs: Belief[]): Promise<BeliefSummary[]>
  // References, each once, with the Belief as it is now, also if it is retired.
  cited(refs: BeliefRef[]): Promise<CitedBelief[]>
  sources(refs: SourceRef[]): Promise<CitedSource[]>
}

const sourceKey = ({ source_id, locator }: SourceRef) => `${source_id} ${locator ?? ""}`
const distinct = <T>(items: T[], keyOf: (item: T) => string): T[] => [...new Map(items.map(item => [keyOf(item), item])).values()]

export const distinctSources = (refs: SourceRef[]): SourceRef[] => distinct(refs, sourceKey)

export function createBeliefViews(catalog: Pick<BeliefCatalog, "named" | "sourcesOf">): BeliefViews {
  async function sourcesOf(refs: SourceRef[]) {
    const found = await catalog.sourcesOf([...new Set(refs.map(({ source_id }) => source_id))])
    return new Map(found.map(source => [source.id, source]))
  }

  async function summaries(beliefs: Belief[]): Promise<BeliefSummary[]> {
    const sources = await sourcesOf(beliefs.flatMap(({ basis }) => basis.source_refs))
    return beliefs.map(belief => ({
      ref: refOf(belief),
      displayId: displayId(DisplayKind.Belief, belief.id),
      kind: belief.kind,
      state: belief.state,
      subject: belief.subject,
      aspect: belief.aspect,
      claim: belief.claim,
      scope: belief.scope,
      confidence: belief.confidence,
      createdAt: belief.created_at,
      retiredAt: belief.retirement?.at ?? null,
      origins: [...new Set(belief.basis.source_refs.flatMap(({ source_id }) => sources.get(source_id)?.origin.location ?? []))],
    }))
  }

  return {
    summaries,

    async cited(refs) {
      const named = distinct(refs, beliefKey)
      const shown = await summaries(await catalog.named(named.map(beliefKey)))
      const byKey = new Map(shown.map(belief => [beliefKey(belief.ref), belief]))
      return named.map(ref => ({ ref, belief: byKey.get(beliefKey(ref)) ?? null }))
    },

    async sources(refs) {
      const named = distinctSources(refs)
      const sources = await sourcesOf(named)
      return named.map(ref => ({ ref, displayId: displayId(DisplayKind.Source, ref.source_id), source: sources.get(ref.source_id) ?? null }))
    },
  }
}

export type KnowledgePorts = {
  canonical: Pick<CanonicalReader, "readSource">
  catalog: BeliefCatalog
  log: Pick<CommitLog, "findCreation" | "findRetirement">
  interaction: Pick<Interaction, "findByOperations">
  findings: Pick<FindingViews, "citing">
  // Which captures belong to a repository or a document, and back.
  captures: Pick<Sources, "capturesOf" | "recordOf">
  views: BeliefViews
}

// What one fragment may hold. A cited range is never cut in the middle of a line.
const FRAGMENT = { lines: 400, characters: 200_000 } as const

const missing = (what: string) => new ApiError(ApiErrorCode.NotFound, `There is no such ${what}`)

const invalid = (message: string) => new ApiError(ApiErrorCode.InvalidInput, message)

// What the list is narrowed to. A filter that says nothing alone is refused, because leaving it out unnoticed would show
// Beliefs of something else.
function subjectOf({ repository, number, document, version }: { repository?: string; number?: number; document?: string; version?: number }): CaptureSubject | null {
  if (repository !== undefined && document !== undefined) throw invalid("Name a repository or a document, not both")
  if (number !== undefined && repository === undefined) throw invalid("`number` needs `repository`")
  if (version !== undefined && document === undefined) throw invalid("`version` needs `document`")
  if (repository !== undefined) return { repository, number }
  return document === undefined ? null : { document, version }
}

type Knowledge = Pick<Handlers<typeof EVIDENCE_OPERATIONS>, "listBeliefs" | "getBelief" | "getSource" | "getSourceFragment"> &
  Pick<Handlers<typeof EXPLORER_OPERATIONS>, "getBeliefReplacements">

export function createKnowledgeHandlers(ports: KnowledgePorts): Knowledge {
  const { canonical, catalog, log, interaction, findings, captures, views } = ports

  // The answer of a person is admitted under an operation of its own, whose cause is the judgment that asked. Of the
  // Tickets of that judgment it is the one whose resolution led to this Belief.
  async function creationOf(belief: Belief): Promise<Origin | null> {
    const ref = refOf(belief)
    const found = await log.findCreation(ref)
    if (found.status !== ReadStatus.Ok) return null
    const { operation_id, actor, causes } = found.value
    const records = causes.length === 0 ? [] : await interaction.findByOperations(causes)
    const resolved = records.find(record => admittedBy(record).some(admitted => beliefKey(admitted) === beliefKey(ref)))
    return { operationId: operation_id, actor, at: belief.created_at, ticketId: resolved?.ticket.id ?? null }
  }

  // Only maintenance retires a Belief, so no Ticket stands here.
  async function retirementOf(belief: Belief): Promise<Origin | null> {
    if (!belief.retirement) return null
    const found = await log.findRetirement(refOf(belief))
    if (found.status !== ReadStatus.Ok) return null
    const { operation_id, actor } = found.value
    return { operationId: operation_id, actor, at: belief.retirement.at, ticketId: null }
  }

  // The retired Beliefs that led to this Belief, one after the other. Several can have the same replacement.
  async function retiredBefore(beliefId: Id): Promise<Belief[]> {
    const found = new Map<Id, Belief>()
    const waiting = [beliefId]
    while (waiting.length > 0) {
      for (const retired of await catalog.replacedBy(waiting.pop()!)) {
        if (found.has(retired.id)) continue
        found.set(retired.id, retired)
        waiting.push(retired.id)
      }
    }
    return [...found.values()]
  }

  // From this Belief along the replacements to the last one. `missing` is a replacement that cannot be found.
  async function chainFrom(beliefId: Id): Promise<{ chain: Belief[]; missing: BeliefRef | null }> {
    const chain: Belief[] = []
    let [belief] = await catalog.named([beliefId])
    while (belief) {
      chain.push(belief)
      const next = belief.retirement?.replaced_by
      if (!next || chain.some(({ id }) => id === next.belief_id)) break
      ;[belief] = await catalog.named([next.belief_id])
      if (!belief) return { chain, missing: next }
    }
    return { chain, missing: null }
  }

  // The whole capture as its lines, exactly as they were captured. Null if it is no text. Only a line feed ends a line,
  // so a carriage return stays, and nothing after the last line feed is not a line.
  async function linesOf(sourceId: string) {
    const read = await canonical.readSource({ source_id: sourceId })
    if (read.status !== ReadStatus.Ok) throw missing("source")
    const { source, bytes } = read.value
    if (!source.media_type.startsWith("text/")) return { source, lines: null }
    const lines = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).split("\n")
    if (lines.at(-1) === "") lines.pop()
    return { source, lines }
  }

  return {
    async listBeliefs({ query }) {
      const { state, kind, text, sourceId, limit, offset } = query
      const subject = subjectOf(query)
      const sourceIds = subject ? await captures.capturesOf(subject) : undefined
      const { beliefs, total, counts } = await catalog.list({ state, kind, text, sourceId, sourceIds, limit, offset })
      return { items: await views.summaries(beliefs), total, limit, offset, counts }
    },

    async getBelief({ params: { beliefId: { belief_id: beliefId } }, viewerId }): Promise<BeliefDetail> {
      const [belief] = await catalog.named([beliefId])
      if (!belief) throw missing("Belief")
      const replacement = belief.retirement?.replaced_by
      const [created, retired, replacing, replaced, premises, sources, citing, about] = await Promise.all([
        creationOf(belief),
        retirementOf(belief),
        catalog.named(replacement ? [replacement.belief_id] : []),
        catalog.replacedBy(beliefId),
        views.cited(belief.basis.premise_refs),
        views.sources(belief.basis.source_refs),
        catalog.citing(beliefId),
        findings.citing({ beliefs: [refOf(belief)] }, viewerId),
      ])
      return {
        belief,
        displayId: displayId(DisplayKind.Belief, beliefId),
        created,
        retired,
        replacedBy: (await views.summaries(replacing))[0] ?? null,
        replaces: await views.summaries(replaced),
        premises,
        sources,
        citedBy: await views.summaries(citing),
        findings: about,
      }
    },

    async getBeliefReplacements({ params: { beliefId: { belief_id: beliefId } } }) {
      const [before, { chain, missing: lost }] = await Promise.all([retiredBefore(beliefId), chainFrom(beliefId)])
      const last = chain.at(-1)
      if (!last) throw missing("Belief")
      const retired = distinct([...before, ...chain], ({ id }) => id)
        .flatMap(belief => (belief.retirement ? [{ belief, retirement: belief.retirement }] : []))
        .sort((a, b) => a.retirement.watermark - b.retirement.watermark)
      const [current, shown, cited, origins] = await Promise.all([
        views.summaries(last.state === BeliefState.Active ? [last] : []),
        views.summaries(retired.map(({ belief }) => belief)),
        views.cited(retired.flatMap(({ retirement }) => retirement.replaced_by ?? [])),
        Promise.all(retired.map(({ belief }) => retirementOf(belief))),
      ])
      const replacementOf = ({ replaced_by }: Retirement) => (replaced_by && cited.find(({ ref }) => beliefKey(ref) === beliefKey(replaced_by))) ?? null
      return {
        ref: { belief_id: beliefId },
        current: current[0] ?? null,
        steps: retired.map(({ retirement }, index) => ({ retired: shown[index]!, replacedBy: replacementOf(retirement), reason: retirement.reason, retiredAt: retirement.at, origin: origins[index]! })),
        missing: lost ? [lost] : [],
      }
    },

    async getSource({ params: { sourceId }, viewerId }) {
      const { source, lines } = await linesOf(sourceId)
      const [citations, about, intake] = await Promise.all([catalog.citationsOf(sourceId), findings.citing({ sourceIds: [sourceId] }, viewerId), captures.recordOf(source)])
      const beliefs = await views.summaries(citations.map(({ belief }) => belief))
      return {
        source,
        displayId: displayId(DisplayKind.Source, sourceId),
        lineCount: lines && lines.length,
        intake,
        citedBy: citations.map(({ ref }, index) => ({ ref, belief: beliefs[index]! })),
        findings: about,
      }
    },

    async getSourceFragment({ params: { sourceId }, query: { locator, context } }): Promise<SourceFragment> {
      const { source, lines } = await linesOf(sourceId)
      if (!lines) throw new ApiError(ApiErrorCode.Unsupported, `A capture of type ${source.media_type} has no lines`)
      const cited = locator === undefined ? null : parseLocator(locator)
      if (cited && cited.end > lines.length) throw missing("line in this source")
      const first = cited ? Math.max(1, cited.start - context) : 1
      const last = cited ? Math.min(lines.length, cited.end + context) : lines.length
      const shown: SourceFragment["lines"] = []
      let characters = 0
      for (let number = first; number <= last && shown.length < FRAGMENT.lines; number++) {
        const text = lines[number - 1]!
        characters += text.length
        // One line is always shown, however long it is.
        if (characters > FRAGMENT.characters && shown.length > 0) break
        shown.push({ number, text, isCited: cited !== null && cited.start <= number && number <= cited.end })
      }
      const isComplete = shown.length === last - first + 1
      return { ref: { source_id: sourceId, ...(locator && { locator }) }, source, lineCount: lines.length, lines: shown, isComplete }
    },
  }
}
