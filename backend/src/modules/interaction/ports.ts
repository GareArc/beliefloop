import type {
  ActorKind,
  AdmissionStatus,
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
  ValueOf,
} from "@beliefloop/contracts"
import type { RankedQuery, RankedRows } from "../../shared/ranked"

// By the time of publication, or the last resolved first and the open ones at the end.
export const FindingOrder = { Newest: "newest", Oldest: "oldest", LastResolved: "last_resolved" } as const
export type FindingOrder = ValueOf<typeof FindingOrder>

// Every filter narrows the findings, and one that is left out does nothing. Pages, totals and counts share them.
export type FindingFilters = {
  ids?: Id[]
  // Whose read state `isRead` and `unread` are about.
  personId?: Id
  unread?: boolean
  delivery?: ReviewDelivery
  classification?: Classification
  resolved?: boolean
  // The kind of actor that asked.
  proposer?: ActorKind
  // What came of the conclusion, with null while nothing did yet. Any of these. An open one has no conclusion.
  admission?: (AdmissionStatus | null)[]
  // Every word of it occurs in the question or in the reason, in any case.
  text?: string
  // Carries one of these Tags, or none of those.
  anyOf?: Id[]
  noneOf?: Id[]
  // Commented, was mentioned or resolved.
  participant?: Id
  // Published at or after `from` and before `to`.
  from?: Timestamp
  to?: Timestamp
}
// For a list that mixes Tickets with other records. The title of a Ticket is its question, and the reason is searched too.
export type FindingSearch = RankedQuery & Omit<FindingFilters, "text">
export type FindingQuery = FindingFilters & { order: FindingOrder; limit: number; offset: number }

// `isRead` is null if the query named no person. `comments` counts the turns of the discussion.
export type Finding = TicketRecord & { isRead: boolean | null; comments: number }
// `total` counts everything that the filters let through. It and the page are of one moment.
export type FindingPage = { findings: Finding[]; total: number }

// How many findings the filters let through, split up. The unread ones are null if the query named no person.
export type FindingCounts = {
  total: number
  unread: number | null
  priority: number
  priorityUnread: number | null
  resolved: number
  difference: number
}

// How far the Human Provider got with a resolution, beside its `intake`. `nextAttemptAt` is null while an attempt runs
// and once the outcome is final. `attempts` counts from the resolution or from the last `retry`.
export type Processing = { attempts: number; lastFailure: OperationFailure | null; nextAttemptAt: Timestamp | null; settledAt: Timestamp | null }

export const HandoffState = { Pending: "pending", Running: "running", Succeeded: "succeeded", Failed: "failed" } as const
export type HandoffState = ValueOf<typeof HandoffState>
// The handoff of one resolution, for a list of work. One whose process died is pending once its lease is over.
export type HandoffRecord = Processing & { ticketId: Id; question: string; resolvedAt: Timestamp; state: HandoffState }
// The Beliefs that a Ticket is about or rests on, and the captures that it cites directly.
export type CitedEvidence = { beliefs?: BeliefRef[]; sourceIds?: Id[] }
// At most `limit` of them, the first in `order`, and none that names anything of `except`. The oldest come first by default.
export type CitingOptions = { except?: CitedEvidence; limit?: number; order?: typeof FindingOrder.Oldest | typeof FindingOrder.Newest }
// `ticketId` asks for the one of this Ticket.
export type HandoffQuery = { state?: HandoffState; ticketId?: Id; limit: number; now: Date }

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
// A retry that does not count was no fault of the handoff. Without a `lastFailure` the earlier one stays.
export type Settlement = { admission: AdmissionResult; settledAt: Date } | { lastFailure?: OperationFailure; claimableAt: Date; countsAttempt: boolean }

export interface InteractionStore {
  // Checks `premises` and stores the Ticket in one transaction that no canonical write can come between. Returns the
  // Ticket that its candidate already has, whatever the premises are by now.
  publish(ticket: Ticket, premises: BeliefRef[]): Promise<PublicationResult>
  find(ticketId: Id, personId?: Id): Promise<StoredFinding | null>
  // Those of one judgment stand together, in output order.
  findByOperations(operationIds: Id[]): Promise<TicketRecord[]>
  list(query: FindingQuery): Promise<FindingPage>
  search(query: FindingSearch): Promise<RankedRows>
  count(filters: FindingFilters): Promise<FindingCounts>
  // The last resolved first.
  handoffs(query: HandoffQuery): Promise<HandoffRecord[]>
  // The Tickets that are about any of these Beliefs, rest on one as a premise or cite one of these captures
  // directly.
  citing(evidence: CitedEvidence, options?: CitingOptions): Promise<Id[]>
  // The Tickets, open and resolved, that carry one of these Tags, or any Tag for null. Without a person none is unread.
  tagged(tagIds: Id[] | null, personId?: Id): Promise<TaggedFinding[]>
  // Those of open Tickets only, by premise or target, those that share the most of these Beliefs first.
  findOpen(beliefs: BeliefRef[], limit: number): Promise<Ticket[]>
  // The people whom any discussion or resolution names: speakers, mentioned ones and resolvers, each once.
  participants(): Promise<Id[]>
  // Returns those that exist.
  setRead(ticketIds: Id[], personId: Id, isRead: boolean): Promise<Id[]>
  // Runs `work` in one transaction that locks the Ticket. Null if there is no such Ticket.
  discuss<T>(ticketId: Id, work: (open: OpenTicket) => Promise<T>): Promise<T | null>

  // Takes the pending handoff that has been due the longest. Until `leaseEnd` nobody else gets it.
  claim(input: { now: Date; leaseEnd: Date }): Promise<Handoff | null>
  // Both do nothing and return false if the claim is no longer the present one.
  renew(handoff: Pick<Handoff, "ticket" | "claim">, leaseEnd: Date): Promise<boolean>
  // Records a failure for good in the same transaction, so that a retry cannot erase that it happened.
  settle(handoff: Pick<Handoff, "ticket" | "claim">, settlement: Settlement): Promise<boolean>
  // Makes a handoff that ended without an admission pending again. Changes nothing for any other.
  restart(ticketId: Id, now: Date): Promise<void>
}
