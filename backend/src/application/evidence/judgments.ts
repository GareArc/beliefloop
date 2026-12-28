import {
  Assessment,
  type BeliefRef,
  beliefKey,
  type Id,
  type JudgmentOutput,
  JudgmentRecord,
  OutputType,
  type SeedResult,
  SeedStatus,
  type SourceRef,
  type Ticket,
  type TicketRecord,
  type TraceEvent,
  TraceEventName,
} from "@beliefloop/contracts"
import {
  ApiError,
  ApiErrorCode,
  type AttemptView,
  displayId,
  DisplayKind,
  type EVIDENCE_OPERATIONS,
  type EvidenceUseView,
  type Handlers,
  type JudgmentDetail,
  type JudgmentSummary,
  type ModelUsageView,
  type RunView,
} from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import { breakDownUsage, evidenceUses, type JudgmentEntry, observationsIn, type RunRecord, runRecord, type TraceCatalog, type TraceStore, type UsageCounter } from "../../modules/trace"
import { matcherOf } from "../matching"
import type { BeliefViews } from "./beliefs"

// What everybody may know of one recorded judgment: the record without its withheld questions, and the Ticket of each
// question that it still holds. Nothing in it tells that something was left out. An inference is a Belief and therefore
// public, whatever was asked about it.
export type PublicJudgment = { entry: JudgmentEntry; record: JudgmentRecord; tickets: Ticket[]; ticketOf: Map<JudgmentOutput, Ticket> }

// M4 names what was wrong with an answer that it did not accept, and so with questions that nobody was asked.
const isRefused = (reason: string) => reason.startsWith("No valid result")
const REFUSED = "The investigation gave no valid result for this Seed"

function publicPart(entry: JudgmentEntry, { operationId, results }: JudgmentRecord, published: TicketRecord[]): PublicJudgment {
  const ticketOf = new Map<JudgmentOutput, Ticket>()
  const shown = results.map((result, resultIndex): SeedResult => {
    if (result.status === SeedStatus.Unresolved) return isRefused(result.reason) ? { ...result, reason: REFUSED } : result
    const kept = result.outputs.flatMap((output, outputIndex): { output: JudgmentOutput; outputIndex: number; ticket: Ticket | null }[] => {
      if (output.type === OutputType.Inferred) return [{ output, outputIndex, ticket: null }]
      const ticket = published.find(
        ({ ticket: { candidate } }) => candidate.output.resultIndex === resultIndex && candidate.output.outputIndex === outputIndex,
      )?.ticket
      return ticket ? [{ output, outputIndex, ticket }] : []
    })
    const outputs = kept.map(({ output, ticket }): JudgmentOutput => {
      if (output.type === OutputType.Inferred) return output
      const { target } = output.intent
      // The inference that it is about can have moved up.
      const moved = "ref" in target ? target : { outputIndex: kept.findIndex(({ outputIndex }) => outputIndex === target.outputIndex) }
      const question = { ...output, intent: { ...output.intent, target: moved } }
      ticketOf.set(question, ticket!)
      return question
    })
    return { ...result, outputs }
  })
  return { entry, record: { operationId, results: shown }, tickets: published.map(({ ticket }) => ticket), ticketOf }
}

export type SearchableJudgment = { judgment: PublicJudgment; title: string; texts: string[] }

export type JudgmentViews = {
  count(): Promise<number>
  latest(limit: number): Promise<PublicJudgment[]>
  // Those of these operations that recorded one.
  named(operationIds: Id[]): Promise<PublicJudgment[]>
  // The Beliefs that each of them created, in output order.
  createdBy(judgments: PublicJudgment[]): Promise<Map<Id, BeliefRef[]>>
  summaries(judgments: PublicJudgment[]): Promise<JudgmentSummary[]>
  // Every one with the words by which it can be found, the last recorded first. The title is that of its summary.
  searchable(): Promise<SearchableJudgment[]>
  // Every word occurs in the claims of the Seeds, in the inferences, in the shown reasons or in the published questions.
  search(text: string, limit: number): Promise<{ items: JudgmentSummary[]; total: number }>
  handlers: Pick<Handlers<typeof EVIDENCE_OPERATIONS>, "listJudgments" | "getJudgment">
}

export type JudgmentPorts = {
  traces: TraceCatalog & Pick<TraceStore, "runsOf">
  catalog: Pick<BeliefCatalog, "commitsOf" | "named">
  interaction: Pick<Interaction, "findByOperations">
  views: BeliefViews
}

const EVENTS_PER_READ = 100

const isAligned = (result: SeedResult) => result.status === SeedStatus.Covered && result.assessment === Assessment.Aligned
export const alignedIn = ({ record }: PublicJudgment) => record.results.filter(isAligned).length
export const unresolvedIn = ({ record }: PublicJudgment) => record.results.filter(({ status }) => status === SeedStatus.Unresolved).length
export const inferencesIn = ({ record }: PublicJudgment) =>
  record.results.flatMap(({ outputs }) => outputs).filter(({ type }) => type === OutputType.Inferred).length

// The recorded message can name the outputs of an answer that nobody accepted, or repeat what a service sent. The code says
// enough about what went wrong.
function failureOf({ end }: RunRecord): RunView["failure"] {
  return end?.failure ? { ...end.failure, message: `This attempt ended with the failure ${end.failure.code}` } : null
}

// One attempt of any operation. Its usage is that of its own calls alone.
export const attemptOf = (run: RunRecord, events: TraceEvent[]): AttemptView => ({
  runId: run.runId,
  actor: run.actor,
  startedAt: run.startedAt,
  endedAt: run.end?.at ?? null,
  status: run.end?.status ?? null,
  failure: failureOf(run),
  usage: usageOf(events),
})

export function createJudgmentViews({ traces, catalog, interaction, views }: JudgmentPorts): JudgmentViews {
  // A recorded judgment never changes, so its content is read once in the life of this process.
  const known = new Map<Id, JudgmentRecord>()

  async function open(entries: JudgmentEntry[]): Promise<PublicJudgment[]> {
    const unread = entries.filter(({ operationId }) => !known.has(operationId))
    for (let start = 0; start < unread.length; start += EVENTS_PER_READ) {
      const events = await traces.eventsAt(unread.slice(start, start + EVENTS_PER_READ).map(({ trace }) => trace))
      for (const { data } of events) {
        const record = JudgmentRecord.parse(data)
        known.set(record.operationId, record)
      }
    }
    const published = Map.groupBy(
      entries.length === 0 ? [] : await interaction.findByOperations(entries.map(({ operationId }) => operationId)),
      ({ ticket }) => ticket.candidate.operationId,
    )
    return entries.map(entry => publicPart(entry, known.get(entry.operationId)!, published.get(entry.operationId) ?? []))
  }
  const all = async () => open(await traces.judgments())

  async function createdBy(judgments: PublicJudgment[]) {
    const entries = await catalog.commitsOf(judgments.filter(judgment => inferencesIn(judgment) > 0).map(({ entry }) => entry.operationId))
    return new Map(entries.map(({ commit }) => [commit.operation_id, commit.changes.map(({ belief }) => belief)]))
  }

  async function claimsOf(refs: BeliefRef[]) {
    return new Map((await catalog.named(refs.map(beliefKey))).map(({ id, claim }) => [id, claim]))
  }

  async function summaries(judgments: PublicJudgment[]): Promise<JudgmentSummary[]> {
    const claims = await claimsOf(judgments.map(({ record }) => record.results[0]!.seed))
    return judgments.map(judgment => {
      const { entry, record, tickets } = judgment
      return {
        operationId: entry.operationId,
        displayId: displayId(DisplayKind.Judgment, entry.operationId),
        actor: entry.actor,
        recordedAt: entry.recordedAt,
        seeds: record.results.length,
        aligned: alignedIn(judgment),
        unresolved: unresolvedIn(judgment),
        inferences: inferencesIn(judgment),
        ticketIds: tickets.map(({ id }) => id),
        headline: claims.get(beliefKey(record.results[0]!.seed)) ?? null,
      }
    })
  }

  async function searchable(): Promise<SearchableJudgment[]> {
    const judgments = await all()
    const claims = await claimsOf(judgments.flatMap(({ record }) => record.results.map(({ seed }) => seed)))
    return judgments.map(judgment => {
      const { entry, record, tickets } = judgment
      const texts = [
        ...record.results.flatMap(result => [
          claims.get(beliefKey(result.seed)) ?? "",
          result.status === SeedStatus.Unresolved ? result.reason : (result.basis?.reason ?? ""),
          ...result.outputs.flatMap(output => (output.type === OutputType.Inferred ? [output.draft.claim, output.draft.basis.reason] : [])),
        ]),
        ...tickets.flatMap(({ question, reason }) => [question, reason]),
      ]
      return { judgment, title: claims.get(beliefKey(record.results[0]!.seed)) ?? entry.operationId, texts }
    })
  }

  async function resultsOf(judgment: PublicJudgment): Promise<JudgmentDetail["results"]> {
    const { entry, record, ticketOf } = judgment
    // The inferences of a judgment are the changes of its commit, in the same order.
    const created = (await createdBy([judgment])).get(entry.operationId) ?? []
    const cited = await views.cited([...record.results.map(({ seed }) => seed), ...created])
    const summaryOf = (ref: BeliefRef) => cited.find(belief => beliefKey(belief.ref) === beliefKey(ref))?.belief ?? null
    let inference = 0
    return record.results.map(result => {
      const { seed, status } = result
      const basis = result.status === SeedStatus.Covered ? result.basis : undefined
      return {
        seed,
        belief: summaryOf(seed),
        status,
        assessment: (result.status === SeedStatus.Covered && result.assessment) || null,
        reason: result.status === SeedStatus.Unresolved ? result.reason : (basis?.reason ?? null),
        premises: basis?.premise_refs ?? [],
        sources: basis?.source_refs ?? [],
        outputs: result.outputs.map(output => {
          if (output.type === OutputType.Inferred) {
            const { claim, basis } = output.draft
            const became = created[inference++]
            return {
              type: output.type,
              belief: became ? summaryOf(became) : null,
              claim,
              premises: basis.premise_refs,
              sources: basis.source_refs,
              reason: basis.reason,
            }
          }
          const { id, question, classification, delivery, basis, reason } = ticketOf.get(output)!
          return { type: output.type, ticketId: id, question, classification, delivery, premises: basis.premise_refs, sources: basis.source_refs, reason }
        }),
      }
    })
  }

  function runView(events: TraceEvent[], { record }: PublicJudgment): RunView | null {
    const run = runRecord(events)
    if (!run) return null
    const shown = events.map(event => (event.name === TraceEventName.JudgmentRecorded ? { ...event, data: record as TraceEvent["data"] } : event))
    return {
      ...attemptOf(run, events),
      projections: run.projections,
      searches: run.searches.map(({ contributions, ...search }) => ({
        ...search,
        contributions: contributions.map(({ projection, status, checkpoint, limitations }) => ({ projection, status, checkpoint, limitations })),
      })),
      evidence: evidenceUses(shown).map(({ record, stage, observed, attribution }): EvidenceUseView => {
        const seeds = attribution === "unknown" ? attribution : attribution.flatMap(subject => ("seed" in subject ? [subject.seed] : []))
        return { record, stage, observed, seeds }
      }),
    }
  }

  return {
    count: async () => (await traces.judgments()).length,
    latest: async limit => open((await traces.judgments()).slice(0, limit)),
    named: async operationIds => open((await traces.judgments()).filter(({ operationId }) => operationIds.includes(operationId))),
    createdBy,
    summaries,

    searchable,

    async search(text, limit) {
      const matches = matcherOf(text)
      const found = (await searchable()).filter(({ texts }) => matches(...texts))
      return { items: await summaries(found.slice(0, limit).map(({ judgment }) => judgment)), total: found.length }
    },

    handlers: {
      async listJudgments({ query: { outcome, limit, offset } }) {
        const entries = await traces.judgments()
        const page = { limit, offset }
        if (!outcome) return { items: await summaries(await open(entries.slice(offset, offset + limit))), total: entries.length, ...page }
        const matching = (await open(entries)).filter(judgment => {
          const [hasFinding, hasAligned] = [judgment.tickets.length > 0, alignedIn(judgment) > 0]
          return { finding: hasFinding, aligned: hasAligned, none: !hasFinding && !hasAligned }[outcome]
        })
        return { items: await summaries(matching.slice(offset, offset + limit)), total: matching.length, ...page }
      },

      async getJudgment({ params: { operationId } }) {
        const entry = (await traces.judgments()).find(judgment => judgment.operationId === operationId)
        if (!entry) throw new ApiError(ApiErrorCode.NotFound, "There is no such judgment")
        const [judgment] = (await open([entry])) as [PublicJudgment]
        const runIds = await traces.runsOf(operationId)
        const byRun = Map.groupBy(await traces.eventsOf(runIds), ({ runId }) => runId)
        const runs = runIds.flatMap(runId => runView(byRun.get(runId) ?? [], judgment) ?? [])
        const results = await resultsOf(judgment)
        const evidence = runs.flatMap(run => run.evidence.map(({ record }) => record))
        const cited = results.flatMap(result => [result, ...result.outputs])
        const beliefs: BeliefRef[] = [
          ...results.map(({ seed }) => seed),
          ...cited.flatMap(({ premises }) => premises),
          ...runs.flatMap(({ searches }) => searches.flatMap(({ hits }) => hits)),
          ...evidence.flatMap(record => ("belief" in record ? [record.belief] : [])),
        ]
        const sources: SourceRef[] = [...cited.flatMap(({ sources }) => sources), ...evidence.flatMap(record => ("source" in record ? [record.source] : []))]
        const deciding = byRun.get(entry.trace.runId) ?? []
        const observed = observationsIn(deciding)
        return {
          summary: (await summaries([judgment]))[0]!,
          causes: runRecord(deciding)?.causes ?? [],
          results,
          runs,
          recordedBy: entry.trace.runId,
          beliefs: (await views.cited(beliefs)).map(cited => ({ ...cited, observed: observed.get(beliefKey(cited.ref)) ?? null })),
          sources: await views.sources(sources),
        }
      },
    },
  }
}

const sum = (counters: UsageCounter[]): UsageCounter => ({
  known: counters.reduce((total, { known }) => total + known, 0),
  unknownCalls: counters.reduce((total, { unknownCalls }) => total + unknownCalls, 0),
})

// One line per model and purpose. A purpose that nobody stated is null.
export function usageOf(events: TraceEvent[]): ModelUsageView[] {
  const lines = Map.groupBy(breakDownUsage(events), ({ model, purpose }) => `${model} ${purpose}`)
  return [...lines.values()].map(group => {
    const tokens = (name: "inputTokens" | "cachedInputTokens" | "outputTokens" | "totalTokens") => sum(group.map(line => line.tokens[name]))
    return {
      model: group[0]!.model,
      purpose: group[0]!.purpose,
      calls: group.reduce((total, { calls }) => total + calls, 0),
      failed: group.reduce((total, { failed }) => total + failed, 0),
      inputTokens: tokens("inputTokens"),
      cachedInputTokens: tokens("cachedInputTokens"),
      outputTokens: tokens("outputTokens"),
      totalTokens: tokens("totalTokens"),
    }
  })
}
