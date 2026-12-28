import { type Belief, beliefKey, type BeliefKind, type BeliefState, type Classification, type Id, refOf, type Timestamp } from "@beliefloop/contracts"
import { type DiscoveryHit, EntityKind, type EntityLink, FindingStatus, toLink } from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import type { Sources } from "../../modules/sources"
import type { Topics } from "../../modules/topics"
import { type RankedQuery, type RankedRows, rankInMemory } from "../../shared/ranked"
import type { JudgmentViews } from "../evidence"
import type { People } from "../people"

// What narrows a list, apart from the words. A kind that does not know one of the given ones is left out as a whole.
export type Filters = {
  topic?: Id
  status?: FindingStatus
  classification?: Classification
  participant?: Id
  state?: BeliefState
  beliefKind?: BeliefKind
  from?: Timestamp
  to?: Timestamp
}
const TIME = { from: true, to: true } as const
export const KNOWN_FILTERS: Record<EntityKind, Partial<Record<keyof Filters, true>>> = {
  [EntityKind.Ticket]: { topic: true, status: true, classification: true, participant: true, ...TIME },
  [EntityKind.Belief]: { topic: true, state: true, beliefKind: true, ...TIME },
  [EntityKind.Source]: TIME,
  [EntityKind.Document]: TIME,
  [EntityKind.Judgment]: TIME,
  [EntityKind.Topic]: {},
  [EntityKind.Member]: {},
}

// `lines` are the recorded texts beside the title in which the words can stand.
export type Shown = { entity: EntityLink; status: DiscoveryHit["status"]; lines: string[] }
// `show` reads what one page shows of its rows. A record that is gone by then is left out.
export type Found = RankedRows & { show(ids: string[], words: string[]): Promise<Map<string, Shown>> }
// `near` is what another search found for the same text, the best first. The first few that the filters let through match too.
export type FinderQuery = RankedQuery & { near?: { ids: Id[]; limit: number } }
export type Finder = (query: FinderQuery, filters: Filters, viewerId: Id) => Promise<Found>

export type BeliefSearch = FinderQuery & {
  state?: BeliefState
  kind?: BeliefKind
  // Only these. No Belief matches an empty list.
  ids?: Id[]
  // Created at or after `from` and before `to`.
  from?: Timestamp
  to?: Timestamp
}
export type SourceSearch = RankedQuery & { from?: Timestamp; to?: Timestamp }
// How this search looks through the canonical records. It only reads them, and the Cognitive Core knows nothing of it.
export interface RecordSearch {
  // The title of a Belief is its claim, and the subject, the aspect and the scope are searched too.
  searchBeliefs(query: BeliefSearch): Promise<RankedRows>
  // The title of a capture is its location. The version and, of a text, the content are searched too.
  searchSources(query: SourceSearch): Promise<RankedRows>
  // Of each of these captures that is a text, a part of the line that holds the most of these words, as it stands there.
  // One without any of them is left out.
  linesOf(sourceIds: Id[], words: string[]): Promise<Map<Id, string>>
}

export type FinderPorts = {
  catalog: Pick<BeliefCatalog, "named" | "sourcesOf">
  records: RecordSearch
  interaction: Pick<Interaction, "search" | "list" | "tagged">
  topics: Pick<Topics, "list" | "activeOf">
  sources: Pick<Sources, "searchDocuments" | "linesOf">
  judgments: Pick<JudgmentViews, "searchable">
  people: Pick<People, "directory">
}

export const beliefLink = (belief: Belief): EntityLink => toLink({ kind: EntityKind.Belief, belief: refOf(belief) }, belief.claim)
export const ticketLink = ({ id, question }: { id: Id; question: string }): EntityLink => toLink({ kind: EntityKind.Ticket, ticketId: id }, question)
export const sourceLink = ({ id, origin }: { id: Id; origin: { location: string } }): EntityLink => toLink({ kind: EntityKind.Source, source: { source_id: id } }, origin.location)
export const documentLink = (name: string): EntityLink => toLink({ kind: EntityKind.Document, document: name }, name)
export const judgmentLink = (operationId: Id, title: string): EntityLink => toLink({ kind: EntityKind.Judgment, operationId }, title)
export const topicLink = ({ id, name }: { id: Id; name: string }): EntityLink => toLink({ kind: EntityKind.Topic, topicId: id }, name)
export const memberLink = ({ id, name }: { id: Id; name: string }): EntityLink => toLink({ kind: EntityKind.Member, memberId: id }, name)

type Held = { id: string; at: Timestamp | null; title: string; texts: string[]; entity: EntityLink }
const plain = (entity: EntityLink, lines: string[] = []): Shown => ({ entity, status: null, lines })
const linesIn = (texts: string[]) => texts.flatMap(text => text.split("\n"))

function searchHeld(records: Held[], query: RankedQuery): Found {
  const byId = new Map(records.map(record => [record.id, record]))
  return {
    ...rankInMemory(records, query, id => id),
    show: async ids => new Map(ids.map(id => [id, plain(byId.get(id)!.entity, linesIn(byId.get(id)!.texts))])),
  }
}

// How each kind is searched. The owner of the records does it, and every finder has the same order.
export function createFinders({ catalog, records, interaction, topics, sources, judgments, people }: FinderPorts): Record<EntityKind, Finder> {
  // A pending Topic is private, so it narrows to nothing, just like one that does not exist.
  const isActive = async (topic: Id) => (await topics.activeOf([topic])).length > 0

  return {
    async [EntityKind.Ticket]({ near: _, ...query }, { topic, status, classification, participant, from, to }, viewerId) {
      const narrowed = topic === undefined ? {} : (await isActive(topic)) ? { anyOf: [topic] } : { ids: [] }
      const found = await interaction.search({ ...query, ...narrowed, classification, participant, from, to, ...(status && { resolved: status === FindingStatus.Resolved }) })
      return {
        ...found,
        async show(ids) {
          const { findings } = await interaction.list({ ids, personId: viewerId, limit: ids.length })
          return new Map(findings.map(({ ticket, resolution }) => [ticket.id, { entity: ticketLink(ticket), status: resolution ? FindingStatus.Resolved : FindingStatus.Open, lines: linesIn([ticket.reason]) }]))
        },
      }
    },

    async [EntityKind.Belief](query, { topic, state, beliefKind, from, to }) {
      const adopted = topic === undefined ? undefined : (await isActive(topic)) ? (await interaction.tagged([topic])).flatMap(({ adopted }) => adopted.map(beliefKey)) : []
      const found = await records.searchBeliefs({ ...query, state, kind: beliefKind, ids: adopted && [...new Set(adopted)], from, to })
      return {
        ...found,
        show: async ids => new Map((await catalog.named(ids)).map(belief => [belief.id, { entity: beliefLink(belief), status: belief.state, lines: linesIn([belief.aspect, belief.subject, belief.scope]) }])),
      }
    },

    async [EntityKind.Source]({ near: _, ...query }, { from, to }) {
      const found = await records.searchSources({ ...query, from, to })
      return {
        ...found,
        async show(ids, words) {
          const [captures, lines] = await Promise.all([catalog.sourcesOf(ids), records.linesOf(ids, words)])
          return new Map(captures.map(capture => [capture.id, plain(sourceLink(capture), [lines.get(capture.id) ?? [], capture.origin.version ?? []].flat())]))
        },
      }
    },

    async [EntityKind.Document]({ near: _, ...query }, { from, to }) {
      const found = await sources.searchDocuments({ ...query, from, to })
      return {
        ...found,
        async show(names, words) {
          const lines = await sources.linesOf(names, words)
          return new Map(names.map(name => [name, plain(documentLink(name), [lines.get(name) ?? []].flat())]))
        },
      }
    },

    async [EntityKind.Judgment](query, { from, to }) {
      const recorded = (await judgments.searchable()).map(({ judgment: { entry }, title, texts }): Held => ({ id: entry.operationId, at: entry.recordedAt, title, texts, entity: judgmentLink(entry.operationId, title) }))
      return searchHeld(recorded.filter(({ at }) => (!from || at! >= from) && (!to || at! < to)), query)
    },

    async [EntityKind.Topic](query, _, viewerId) {
      const { topics: active } = await topics.list({ viewerId, limit: Number.MAX_SAFE_INTEGER, offset: 0 })
      return searchHeld(active.map(({ id, name, description }) => ({ id, at: null, title: name, texts: description ? [description] : [], entity: topicLink({ id, name }) })), query)
    },

    // Also those who only stand in earlier records, because the directory shows them to everybody.
    async [EntityKind.Member](query) {
      const { members, historical } = await people.directory()
      return searchHeld(
        [
          ...members.map(({ id, name, title, email }) => ({ id, at: null, title: name, texts: [title, email].filter(text => text !== null), entity: memberLink({ id, name }) })),
          ...historical.map(({ id, name }) => ({ id, at: null, title: name, texts: [], entity: memberLink({ id, name }) })),
        ],
        query,
      )
    },
  }
}

const EXCERPT = { before: 100, length: 300 }

// The part of a line that holds the most of the words, or null if none holds any.
export function excerptOf(lines: string[], words: string[]): string | null {
  const wanted = words.map(word => word.toLowerCase())
  const held = lines.map(line => ({ line, places: wanted.map(word => line.toLowerCase().indexOf(word)).filter(place => place >= 0) }))
  const [best] = held.toSorted((one, other) => other.places.length - one.places.length)
  if (!best || best.places.length === 0) return null
  // By whole characters, so that none is cut in two.
  const start = Math.max(0, [...best.line.slice(0, Math.min(...best.places))].length - EXCERPT.before)
  return [...best.line].slice(start, start + EXCERPT.length).join("")
}
