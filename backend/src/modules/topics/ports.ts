import type { BeliefRef, Id, Timestamp } from "@beliefloop/contracts"

// One entry of the catalog. `key` is its normalized name and unique. `name` is how it was first written.
export type Tag = { id: Id; key: string; name: string; description: string; createdAt: Timestamp }

export interface TopicStore {
  // Stores the Tag unless its key exists, and returns the stored one either way, also if two callers race.
  add(tag: Tag): Promise<Tag>
  // Null asks for every Tag. An unknown ID is left out.
  find(tagIds: Id[] | null): Promise<Tag[]>
  // The Tags whose name or description resembles the text, the best first.
  resembling(text: string, limit: number): Promise<Tag[]>
  pinsOf(personId: Id): Promise<Id[]>
  setPin(tagId: Id, personId: Id, isPinned: boolean): Promise<void>
}

// What the catalog needs to know about a published Ticket that carries a Tag. `adopted` is its target and its premises.
export type TaggedTicket = { id: Id; tags: Id[]; adopted: BeliefRef[]; isUnreadPriority: boolean }

export interface TaggedTickets {
  // The published Tickets, open and resolved, that carry one of these Tags, or any Tag for null. Without a person none
  // counts as unread.
  tagged(tagIds: Id[] | null, personId?: Id): Promise<TaggedTicket[]>
}
