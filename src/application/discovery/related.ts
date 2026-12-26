import { ActorKind, type BeliefRef, beliefKey, type Id, OutputType, ReadStatus, SeedStatus, type SourceRef, type Timestamp } from "../../../contracts"
import { ApiError, ApiErrorCode, type DISCOVERY_OPERATIONS, EntityKind, type EntityLink, type Handlers, type RelatedEntities, RelationType } from "../../../contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import type { Sources } from "../../modules/sources"
import type { Topics } from "../../modules/topics"
import { admittedBy } from "../../modules/trace"
import { type JudgmentViews, refOf } from "../evidence"
import type { People } from "../people"
import { beliefLink, documentLink, judgmentLink, memberLink, sourceLink, ticketLink, topicLink } from "./finders"

export type RelatedPorts = {
  catalog: Pick<BeliefCatalog, "exactly" | "headsOf" | "revisionsOf" | "citing" | "replacedBy" | "sourcesOf" | "citationsOf" | "list">
  interaction: Pick<Interaction, "inspect" | "list" | "citing">
  topics: Pick<Topics, "activeOf">
  sources: Pick<Sources, "documents" | "capturesOf" | "recordOf">
  judgments: Pick<JudgmentViews, "named" | "summaries">
  people: Pick<People, "directory">
}

type Entry = { entity: EntityLink; at: Timestamp | null }
// `entries` holds at least the first `limit`, and `total` counts all if there are more.
type Group = { relation: RelationType; entries: Entry[]; total?: number }
type Related = { entity: EntityLink; groups: Group[] }

const missing = () => new ApiError(ApiErrorCode.NotFound, "There is no such record")
const NONE = { entries: [], total: 0 }

// The newest first, and equal ones by their key.
const newestFirst = (one: Entry, other: Entry) => ((one.at ?? "") < (other.at ?? "") ? 1 : (one.at ?? "") > (other.at ?? "") ? -1 : one.entity.key < other.entity.key ? -1 : 1)

// What the records themselves connect with one record, one step away. A reference that leads nowhere is left out, so that
// every link opens.
export function createRelated({ catalog, interaction, topics, sources, judgments, people }: RelatedPorts): Handlers<typeof DISCOVERY_OPERATIONS>["listRelated"] {
  const distinct = <T>(items: T[], keyOf: (item: T) => string) => [...new Map(items.map(item => [keyOf(item), item])).values()]

  async function evidence(beliefs: BeliefRef[], captures: SourceRef[]): Promise<Entry[]> {
    const [exact, cited] = await Promise.all([catalog.exactly(distinct(beliefs, beliefKey)), catalog.sourcesOf([...new Set(captures.map(({ source_id }) => source_id))])])
    return [...exact.map(belief => ({ entity: beliefLink(belief), at: belief.recorded_at })), ...cited.map(source => ({ entity: sourceLink(source), at: source.captured_at }))]
  }

  const beliefEntries = (heads: Parameters<typeof beliefLink>[0][]): Entry[] => heads.map(head => ({ entity: beliefLink(head), at: head.recorded_at }))

  async function tickets(filter: Parameters<Interaction["list"]>[0], except?: Id): Promise<Pick<Group, "entries" | "total">> {
    const { findings, total } = await interaction.list(filter)
    const others = findings.filter(({ ticket }) => ticket.id !== except)
    return { entries: others.map(({ ticket }) => ({ entity: ticketLink(ticket), at: ticket.publishedAt })), total: except === undefined ? total : total - 1 }
  }

  // The Tickets that cite any of this, beside these Beliefs. Only the newest ones are read.
  async function citedBy(citing: Entry[], total: number, refs: BeliefRef[], captures: Id[], limit: number): Promise<Group> {
    const ids = await interaction.citing(refs, captures)
    const newest = ids.length === 0 ? NONE : await tickets({ ids: ids.slice(-limit), limit })
    return { relation: RelationType.CitedBy, entries: [...citing, ...newest.entries], total: total + ids.length }
  }

  const readers: Record<EntityKind, (id: string, limit: number) => Promise<Related>> = {
    async [EntityKind.Ticket](ticketId, limit) {
      const read = await interaction.inspect(ticketId)
      if (read.status !== ReadStatus.Ok) throw missing()
      const { ticket, resolution, discussion } = read.value
      const [cites, asked, answers, tags, directory] = await Promise.all([
        evidence([ticket.target, ...ticket.basis.premise_refs], ticket.basis.source_refs),
        judgments.named([ticket.candidate.operationId]).then(judgments.summaries),
        evidence(admittedBy(read.value), []),
        topics.activeOf(ticket.tags),
        people.directory(),
      ])
      // One more, because the Ticket is among those that carry its own Topics.
      const sameTopic = tags.length === 0 ? NONE : await tickets({ anyOf: tags.map(({ id }) => id), limit: limit + 1 }, ticketId)
      const names = new Map([...directory.members, ...directory.historical].map(person => [person.id, person]))
      const acts = [
        ...discussion.flatMap(({ speaker, mentions = [], createdAt }) => [...(speaker.kind === ActorKind.Human ? [speaker] : []), ...mentions].map(({ id }) => ({ id, at: createdAt }))),
        ...(resolution ? [{ id: resolution.resolver.id, at: resolution.resolvedAt }] : []),
      ]
      // The last act of each person, because a later one replaces an earlier one.
      const taking = [...new Map(acts.map(({ id, at }) => [id, at]))].flatMap(([id, at]) => (names.has(id) ? [{ entity: memberLink(names.get(id)!), at }] : []))
      return {
        entity: ticketLink(ticket),
        groups: [
          { relation: RelationType.Cites, entries: cites },
          { relation: RelationType.AskedBy, entries: asked.map(({ operationId, headline, recordedAt }) => ({ entity: judgmentLink(operationId, headline ?? operationId), at: recordedAt })) },
          { relation: RelationType.AnsweredWith, entries: answers },
          { relation: RelationType.HasTopic, entries: tags.map(topic => ({ entity: topicLink(topic), at: null })) },
          { relation: RelationType.SameTopic, ...sameTopic },
          { relation: RelationType.TakesPart, entries: taking },
        ],
      }
    },

    async [EntityKind.Belief](key, limit) {
      const [, beliefId, revision] = /^(.+)@(\d+)$/.exec(key) ?? []
      const revisions = beliefId === undefined ? [] : await catalog.revisionsOf(beliefId)
      const belief = revisions.find(each => each.revision === Number(revision))
      if (!belief) throw missing()
      const replacement = revisions.at(-1)!.replaced_by
      const [cites, citing, replaces, replacedBy] = await Promise.all([
        evidence(belief.basis.premise_refs, belief.basis.source_refs),
        catalog.citing(belief.id).then(beliefEntries),
        catalog.replacedBy(belief.id).then(beliefEntries),
        catalog.headsOf(replacement ? [replacement.belief_id] : []).then(beliefEntries),
      ])
      return {
        entity: beliefLink(belief),
        groups: [
          { relation: RelationType.Cites, entries: cites },
          await citedBy(citing, citing.length, revisions.map(refOf), [], limit),
          { relation: RelationType.Replaces, entries: replaces },
          { relation: RelationType.ReplacedBy, entries: replacedBy },
        ],
      }
    },

    async [EntityKind.Source](sourceId, limit) {
      const [source] = await catalog.sourcesOf([sourceId])
      if (!source) throw missing()
      const [citations, record] = await Promise.all([catalog.citationsOf(sourceId), sources.recordOf(source)])
      const citing = beliefEntries(distinct(citations.map(({ belief }) => belief), ({ id }) => id))
      const document = record && "document" in record ? [{ entity: documentLink(record.document), at: null }] : []
      return { entity: sourceLink(source), groups: [{ relation: RelationType.VersionOf, entries: document }, await citedBy(citing, citing.length, [], [sourceId], limit)] }
    },

    async [EntityKind.Document](name, limit) {
      if ((await sources.documents(name)).length === 0) throw missing()
      const captures = await sources.capturesOf({ document: name })
      const { beliefs, total } = await catalog.list({ sourceIds: captures, limit, offset: 0 })
      return { entity: documentLink(name), groups: [await citedBy(beliefEntries(beliefs), total, [], captures, limit)] }
    },

    // Only the public part, in which no withheld question and nothing of its evidence stands.
    async [EntityKind.Judgment](operationId) {
      const found = await judgments.named([operationId])
      const [summary] = await judgments.summaries(found)
      if (!summary) throw missing()
      const { results } = found[0]!.record
      const bases = results.flatMap(result => [
        ...(result.status === SeedStatus.Covered && result.basis ? [result.basis] : []),
        ...result.outputs.flatMap(output => (output.type === OutputType.Inferred ? output.draft.basis : (output.basis ?? []))),
      ])
      const cites = await evidence([...results.map(({ seed }) => seed), ...bases.flatMap(({ premise_refs }) => premise_refs)], bases.flatMap(({ source_refs }) => source_refs))
      return { entity: judgmentLink(operationId, summary.headline ?? operationId), groups: [{ relation: RelationType.Cites, entries: cites }] }
    },

    async [EntityKind.Topic](topicId, limit) {
      const [topic] = await topics.activeOf([topicId])
      if (!topic) throw missing()
      return { entity: topicLink(topic), groups: [{ relation: RelationType.SameTopic, ...(await tickets({ anyOf: [topicId], limit })) }] }
    },

    async [EntityKind.Member](memberId, limit) {
      const { members, historical } = await people.directory()
      const person = [...members, ...historical].find(({ id }) => id === memberId)
      if (!person) throw missing()
      return { entity: memberLink(person), groups: [{ relation: RelationType.TakesPart, ...(await tickets({ participant: memberId, limit })) }] }
    },
  }

  return async ({ params: { key }, query: { limit } }): Promise<RelatedEntities> => {
    const divider = key.indexOf(":")
    const { entity, groups } = await readers[key.slice(0, divider) as EntityKind](key.slice(divider + 1), limit)
    return {
      entity,
      groups: groups.flatMap(({ relation, entries, total = entries.length }) =>
        entries.length === 0 ? [] : [{ relation, entities: entries.toSorted(newestFirst).slice(0, limit).map(({ entity: related }) => related), total }],
      ),
    }
  }
}
