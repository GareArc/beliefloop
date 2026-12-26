import type { Belief } from "../cognition/belief"
import { type CoverageReason, CoverageState, type DISCOVERY_OPERATIONS, type DiscoveryHit, type KindCoverage, type SearchMethod } from "./discovery"
import { EntityKind, type EntityRef, toLink } from "./entity"
import type { Examples, NamedExamples } from "./examples"
import type { Source } from "../cognition/source"

type Names = keyof typeof DISCOVERY_OPERATIONS
type Story = { rule: Belief; observed: Belief; inferred: Belief; ruleSource: Source; pullSource: Source; finding: { id: string; question: string; publishedAt: string }; judgment: { operationId: string; headline: string | null; recordedAt: string }; topic: { id: string; name: string } }

const KINDS = Object.values(EntityKind)
const methodsOf = (kind: EntityKind, hasMeaning: boolean): SearchMethod[] => (kind === EntityKind.Belief && hasMeaning ? ["words", "meaning"] : ["words"])
// Everything is complete apart from the kinds that `except` names.
const coverageOf = (except: Partial<Record<EntityKind, CoverageReason>> = {}): KindCoverage[] =>
  KINDS.map(kind => {
    const reason = except[kind] ?? null
    if (reason === null) return { kind, state: CoverageState.Complete, methods: methodsOf(kind, true), reason }
    const isSearched = reason === "meaning_unavailable" || reason === "index_behind"
    return { kind, state: isSearched ? CoverageState.Degraded : CoverageState.NotSearched, methods: isSearched ? methodsOf(kind, reason === "index_behind") : [], reason }
  })
const countsOf = (counts: Partial<Record<EntityKind, number | null>>) => ({ ticket: 0, belief: 0, source: 0, document: 0, judgment: 0, topic: 0, member: 0, ...counts })
const pageOf = (items: DiscoveryHit[], total = items.length) => ({ items, total, limit: 50, offset: 0 })

export function discoveryExamples({ rule, observed, inferred, ruleSource, pullSource, finding, judgment, topic }: Story) {
  const beliefOf = ({ id, revision, claim }: Belief) => toLink({ kind: EntityKind.Belief, belief: { belief_id: id, revision } }, claim)
  const ticket = toLink({ kind: EntityKind.Ticket, ticketId: finding.id }, finding.question)
  const source = ({ id, origin }: Source) => toLink({ kind: EntityKind.Source, source: { source_id: id } }, origin.location)
  const document = toLink({ kind: EntityKind.Document, document: "upload-rules.md" }, "upload-rules.md")
  const analysis = toLink({ kind: EntityKind.Judgment, operationId: judgment.operationId }, judgment.headline ?? judgment.operationId)
  const topicLink = toLink({ kind: EntityKind.Topic, topicId: topic.id }, topic.name)
  const memberOf = (id: string, name: string) => toLink({ kind: EntityKind.Member, memberId: id } satisfies EntityRef, name)

  const words = { excerpt: null, matched: "words" as const, status: null }
  const beliefHit = (belief: Belief): DiscoveryHit => ({ ...words, entity: beliefOf(belief), at: belief.recorded_at, status: belief.state })
  const hits: DiscoveryHit[] = [
    { ...words, entity: ticket, at: finding.publishedAt, status: "open" },
    beliefHit(rule),
    { ...beliefHit(observed), matched: "meaning", excerpt: observed.aspect },
    beliefHit(inferred),
    { ...words, entity: source(ruleSource), at: ruleSource.captured_at, excerpt: "Every client accepts uploads of up to 50 MB." },
    { ...words, entity: document, at: ruleSource.captured_at },
    { ...words, entity: analysis, at: judgment.recordedAt, excerpt: finding.question },
    { ...words, entity: topicLink, at: null },
  ]
  const counts = countsOf({ ticket: 1, belief: 3, source: 1, document: 1, judgment: 1, topic: 1 })

  const examples: Pick<Examples, Names> = {
    discover: { query: { q: "upload" }, response: { ...pageOf(hits), counts, coverage: coverageOf() } },
    suggest: { query: { q: "upl" }, response: { q: "upl", suggestions: [topicLink, document, beliefOf(rule)] } },
    listRelated: {
      params: { key: ticket.key },
      response: {
        entity: ticket,
        groups: [
          { relation: "cites", entities: [beliefOf(inferred), beliefOf(observed), beliefOf(rule)], total: 3 },
          { relation: "asked_by", entities: [analysis], total: 1 },
          { relation: "has_topic", entities: [topicLink], total: 1 },
          { relation: "takes_part", entities: [memberOf("robin", "Robin Park"), memberOf("alex", "Alex Chen")], total: 2 },
        ],
      },
    },
  }

  const others = KINDS.filter(kind => kind !== EntityKind.Ticket)
  const named: NamedExamples = {
    discover: {
      responses: {
        noHits: { summary: "Nothing was found, with a complete coverage. That is no proof that there is nothing", value: { ...pageOf([]), counts: countsOf({}), coverage: coverageOf() } },
        degraded: {
          summary: "Without the index for meaning. Beliefs are found by their words only, so one is missing here",
          value: { ...pageOf(hits.filter(({ matched }) => matched === "words")), counts: { ...counts, belief: 2 }, coverage: coverageOf({ belief: "meaning_unavailable" }) },
        },
        partlyUnavailable: {
          summary: "The judgments could not be read. Their count is null and not 0",
          value: { ...pageOf(hits.filter(({ entity }) => entity.ref.kind !== EntityKind.Judgment)), counts: { ...counts, judgment: null }, coverage: coverageOf({ judgment: "unavailable" }) },
        },
        filtered: {
          summary: "With `status=open&topic=topic-upload-limits` and without `q`. Only Tickets have a status",
          value: { ...pageOf([{ ...hits[0]!, matched: "filter" }]), counts: { ...Object.fromEntries(others.map(kind => [kind, null])), ticket: 1 } as typeof counts, coverage: coverageOf(Object.fromEntries(others.map(kind => [kind, "filter_excludes"]))) },
        },
      },
      failures: { invalid_input: { unknownKind: `query: kinds must be some of ${KINDS.join(", ")}, each once and separated by commas` } },
    },
    suggest: { responses: { nothing: { summary: "No title has such a word", value: { q: "zz", suggestions: [] } } } },
    listRelated: {
      responses: {
        capture: { summary: "Of a capture: its document and what cites it", value: { entity: source(ruleSource), groups: [{ relation: "version_of", entities: [document], total: 1 }, { relation: "cited_by", entities: [beliefOf(rule)], total: 1 }] } },
        alone: { summary: "No record connects it with another one", value: { entity: source(pullSource), groups: [] } },
      },
    },
  }
  return { examples, named }
}
