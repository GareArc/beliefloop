import {
  type Belief,
  BeliefState,
  type Id,
  type ReadOutcome,
  ReadStatus,
  TOPIC_LIMITS,
  type TopicProposal,
} from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import type { Tag, TaggedTicket, TaggedTickets, TopicStore } from "./ports"

export type TopicsPorts = {
  store: TopicStore
  tickets: TaggedTickets
  // These Beliefs as they are now.
  beliefsOf(beliefIds: Id[]): Promise<Pick<Belief, "id" | "state">[]>
  clock: Pick<Clock, "now">
  // How many distinct published Tickets make a Tag active.
  activeAt: number
}

export type Topic = { id: Id; name: string }
export type TopicOverview = Topic & {
  description: string
  // Distinct published Tickets, open and resolved.
  findings: number
  // Distinct Beliefs that those Tickets adopted, by what they are now.
  beliefs: { active: number; retired: number }
  // Priority findings that the viewer has not read.
  unreadPriority: number
  isPinned: boolean
}
// All words of `text` have to occur in the name or the description.
export type TopicQuery = { viewerId: Id; text?: string; pinned?: boolean; limit: number; offset: number }
export type TopicPage = { topics: TopicOverview[]; total: number }

// What a proposing role sees of a Tag. A pending one is private: this never goes to a public surface.
export type TopicEntry = Topic & { description: string; isActive: boolean; findings: number }

// Topic Lifecycle of M6. A Tag is active once enough published Tickets carry it. That is counted and never stored, so a
// Tag that becomes active shows on its earlier Tickets too, and no Ticket is rewritten. Every public read treats a
// pending Tag like one that does not exist.
export type Topics = {
  // The Tags of a question that is about to be published, each once. An unknown ID is left out. Binding the same
  // proposals again gives the same IDs.
  bind(proposals: TopicProposal[]): Promise<Id[]>
  // The active ones of these Tags.
  activeOf(tagIds: Id[]): Promise<Topic[]>
  activeIds(): Promise<Id[]>
  // Active ones only. Pinned ones first, then those with the most findings, then by name.
  list(query: TopicQuery): Promise<TopicPage>
  get(tagId: Id, viewerId: Id): Promise<ReadOutcome<TopicOverview>>
  pin(tagId: Id, viewerId: Id, isPinned: boolean): Promise<ReadOutcome<TopicOverview>>
  // Only for the proposing roles: active and pending Tags that resemble the text, and the exact ones.
  suggest(text: string, limit: number): Promise<TopicEntry[]>
  describe(tagIds: Id[]): Promise<TopicEntry[]>
}

const spaced = (text: string) => text.trim().replace(/\s+/gu, " ")

// Names with equal keys are one Tag. Upper case comes first, because lower case alone keeps some spellings of one letter
// apart, such as the two forms of a Greek sigma.
export const normalizeName = (name: string): string => spaced(name.normalize("NFKC").toUpperCase().toLowerCase().normalize("NFKC"))

export function createTopics({ store, tickets, beliefsOf, clock, activeAt }: TopicsPorts): Topics {
  type Supported = { tag: Tag; carriers: TaggedTicket[] }

  // These Tags, or all of them for null, with the published Tickets that carry each.
  async function withCarriers(tags: Tag[], tagIds: Id[] | null, viewerId?: Id): Promise<Supported[]> {
    if (tags.length === 0) return []
    const carriers = new Map(tags.map(tag => [tag.id, [] as TaggedTicket[]]))
    for (const ticket of await tickets.tagged(tagIds, viewerId)) for (const tagId of ticket.tags) carriers.get(tagId)?.push(ticket)
    return tags.map(tag => ({ tag, carriers: carriers.get(tag.id)! }))
  }

  async function readActive(tagIds: Id[] | null, viewerId?: Id): Promise<Supported[]> {
    const supported = await withCarriers(tagIds?.length === 0 ? [] : await store.find(tagIds), tagIds, viewerId)
    return supported.filter(({ carriers }) => carriers.length >= activeAt)
  }

  async function overviewsOf(topics: Supported[], pins: Set<Id>): Promise<TopicOverview[]> {
    const adoptedBy = ({ carriers }: Supported) => new Set(carriers.flatMap(({ adopted }) => adopted.map(ref => ref.belief_id)))
    const adopted = [...new Set(topics.flatMap(topic => [...adoptedBy(topic)]))]
    const known = adopted.length > 0 ? await beliefsOf(adopted) : []
    const active = new Set(known.filter(({ state }) => state === BeliefState.Active).map(({ id }) => id))
    return topics.map(topic => {
      const { tag, carriers } = topic
      const beliefs = [...adoptedBy(topic)]
      const present = beliefs.filter(id => active.has(id)).length
      return {
        id: tag.id,
        name: tag.name,
        description: tag.description,
        findings: carriers.length,
        beliefs: { active: present, retired: beliefs.length - present },
        unreadPriority: carriers.filter(({ isUnreadPriority }) => isUnreadPriority).length,
        isPinned: pins.has(tag.id),
      }
    })
  }

  async function get(tagId: Id, viewerId: Id): Promise<ReadOutcome<TopicOverview>> {
    const found = await readActive([tagId], viewerId)
    const [value] = await overviewsOf(found, new Set(await store.pinsOf(viewerId)))
    return value ? { status: ReadStatus.Ok, value } : { status: ReadStatus.NotFound }
  }

  async function describe(tags: Tag[]): Promise<TopicEntry[]> {
    const supported = await withCarriers(tags, tags.map(({ id }) => id))
    return supported.map(({ tag: { id, name, description }, carriers: { length } }) => ({ id, name, description, isActive: length >= activeAt, findings: length }))
  }

  async function bindOne(proposal: TopicProposal): Promise<Tag | undefined> {
    if ("tagId" in proposal) return (await store.find([proposal.tagId]))[0]
    return store.add({
      id: `topic-${crypto.randomUUID()}`,
      key: normalizeName(proposal.name),
      name: spaced(proposal.name),
      description: spaced(proposal.description),
      createdAt: clock.now().toISOString(),
    })
  }

  return {
    async bind(proposals) {
      const bound = new Set<Id>()
      for (const proposal of proposals.slice(0, TOPIC_LIMITS.perQuestion)) {
        const tag = await bindOne(proposal)
        if (tag) bound.add(tag.id)
      }
      return [...bound]
    },

    activeOf: async tagIds => (await readActive(tagIds)).map(({ tag: { id, name } }) => ({ id, name })),
    activeIds: async () => (await readActive(null)).map(({ tag }) => tag.id),

    async list({ viewerId, text, pinned, limit, offset }) {
      const active = await readActive(null, viewerId)
      const pins = new Set(await store.pinsOf(viewerId))
      const words = text === undefined ? [] : normalizeName(text).split(" ")
      const isPinned = ({ tag }: Supported) => pins.has(tag.id)
      const matching = active
        .filter(topic => pinned === undefined || isPinned(topic) === pinned)
        .filter(({ tag }) => words.every(word => `${tag.key} ${normalizeName(tag.description)}`.includes(word)))
        .toSorted((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || b.carriers.length - a.carriers.length || a.tag.key.localeCompare(b.tag.key, "en"))
      return { topics: await overviewsOf(matching.slice(offset, offset + limit), pins), total: matching.length }
    },

    get,

    async pin(tagId, viewerId, isPinned) {
      if ((await readActive([tagId])).length === 0) return { status: ReadStatus.NotFound }
      await store.setPin(tagId, viewerId, isPinned)
      return get(tagId, viewerId)
    },

    suggest: async (text, limit) => describe(await store.resembling(text, limit)),
    describe: async tagIds => describe(tagIds.length > 0 ? await store.find(tagIds) : []),
  }
}
