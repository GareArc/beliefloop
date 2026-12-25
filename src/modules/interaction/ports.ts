import type {
  AdmissionResult,
  BeliefRef,
  Classification,
  DiscussionTurn,
  Id,
  OperationFailure,
  PublicationResult,
  Resolution,
  ReviewDelivery,
  Ticket,
  TicketRecord,
  Timestamp,
} from "../../../contracts"

// What a feed or an inbox asks for. Every filter narrows the list, and one that is left out does nothing.
export type FindingQuery = {
  // Whose read state `isRead` and `unread` are about.
  personId?: Id
  unread?: boolean
  delivery?: ReviewDelivery
  classification?: Classification
  resolved?: boolean
  // Words that the question or the reason contains, in any case.
  text?: string
  limit: number
  offset: number
}

// `isRead` is null if the query named no person.
export type Finding = TicketRecord & { isRead: boolean | null }
// Newest first. `total` counts everything that the filters let through, for a page or a badge.
export type FindingPage = { findings: Finding[]; total: number }

// How far the Human Provider got with a resolution, beside its `intake`. `nextAttemptAt` is null while an attempt runs
// and once the outcome is final. `attempts` counts from the resolution or from the last `retry`.
export type Processing = { attempts: number; lastFailure: OperationFailure | null; nextAttemptAt: Timestamp | null }

export type StoredFinding = Finding & { discussion: DiscussionTurn[]; processing: Processing | null }

// One Ticket while no other turn or resolution of it can be stored.
export type OpenTicket = {
  ticket: Ticket
  resolution: Resolution | null
  discussion: DiscussionTurn[]
  add(turn: DiscussionTurn): Promise<void>
  // Stores the resolution and its pending handoff.
  close(resolution: Resolution): Promise<void>
}

// One published Ticket as the topic catalog sees it. `adopted` is its target and its premises.
export type TaggedFinding = { id: Id; tags: Id[]; adopted: BeliefRef[]; isUnreadPriority: boolean }

export type Handoff = { ticket: Ticket; resolution: Resolution; attempts: number; claim: Id }
// A retry that does not count was no fault of the handoff.
export type Settlement = { admission: AdmissionResult } | { lastFailure: OperationFailure; claimableAt: Date; countsAttempt: boolean }

export interface InteractionStore {
  // Checks `premises` and stores the Ticket in one transaction that no canonical write can come between. Returns the
  // Ticket that its candidate already has, whatever the premises are by now.
  publish(ticket: Ticket, premises: BeliefRef[]): Promise<PublicationResult>
  find(ticketId: Id, personId?: Id): Promise<StoredFinding | null>
  findByOperation(operationId: Id): Promise<TicketRecord[]>
  list(query: FindingQuery): Promise<FindingPage>
  // The Tickets that are about any of these exact Beliefs or rest on one as a premise, the oldest first.
  citing(beliefs: BeliefRef[]): Promise<Id[]>
  // The Tickets, open and resolved, that carry one of these Tags, or any Tag for null. Without a person none is unread.
  tagged(tagIds: Id[] | null, personId?: Id): Promise<TaggedFinding[]>
  // False if there is no such Ticket.
  setRead(ticketId: Id, personId: Id, isRead: boolean): Promise<boolean>
  // Runs `work` in one transaction that locks the Ticket. Null if there is no such Ticket.
  discuss<T>(ticketId: Id, work: (open: OpenTicket) => Promise<T>): Promise<T | null>

  // Takes the pending handoff that has been due the longest. Until `leaseEnd` nobody else gets it.
  claim(input: { now: Date; leaseEnd: Date }): Promise<Handoff | null>
  // Both do nothing and return false if the claim is no longer the present one.
  renew(handoff: Pick<Handoff, "ticket" | "claim">, leaseEnd: Date): Promise<boolean>
  settle(handoff: Pick<Handoff, "ticket" | "claim">, settlement: Settlement): Promise<boolean>
  // Makes a handoff that ended without an admission pending again. Changes nothing for any other.
  restart(ticketId: Id, now: Date): Promise<void>
}
