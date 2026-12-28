import { z } from "zod"
import { ActorRef, type AdmissionResult, beliefKey, BeliefRef, type DiscussionTurn, Id, type OperationFailure, type Resolution, Text, type Ticket, type Timestamp, type ValueOf } from "@beliefloop/contracts"

export const NoticeKind = {
  FindingPublished: "finding_published",
  PinnedTopic: "pinned_topic",
  Mentioned: "mentioned",
  TicketResolved: "ticket_resolved",
  ConclusionAdmitted: "conclusion_admitted",
  ConclusionFailed: "conclusion_failed",
  IntakeFailed: "intake_failed",
  RoleChanged: "role_changed",
} as const
export type NoticeKind = ValueOf<typeof NoticeKind>

// What a notice opens. `label` is what it was called then.
const label = Text
export const NoticeTarget = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ticket"), ticketId: Id, label }),
  z.strictObject({ type: z.literal("belief"), belief: BeliefRef, label }),
  z.strictObject({ type: z.literal("document"), document: Text, version: z.int().positive(), label }),
  z.strictObject({ type: z.literal("pull_request"), repository: Text, number: z.int().positive(), label }),
  z.strictObject({ type: z.literal("topic"), topicId: Id, label }),
  z.strictObject({ type: z.literal("member"), memberId: Id, label }),
])
export type NoticeTarget = z.infer<typeof NoticeTarget>

export function targetKey(target: NoticeTarget): string {
  switch (target.type) {
    case "ticket":
      return `ticket:${target.ticketId}`
    case "belief":
      return `belief:${beliefKey(target.belief)}`
    case "document":
      return `document:${target.document}@${target.version}`
    case "pull_request":
      return `pull_request:${target.repository}#${target.number}`
    case "topic":
      return `topic:${target.topicId}`
    case "member":
      return `member:${target.memberId}`
  }
}

// What one person is told of one occurrence.
export const Notice = z.strictObject({
  personId: Id,
  kind: z.enum(NoticeKind),
  // Null if it was the server.
  actor: ActorRef.nullable(),
  excerpt: Text.nullable(),
  target: NoticeTarget,
})
export type Notice = z.infer<typeof Notice>
export type StoredNotice = Omit<Notice, "personId"> & { id: Id; at: Timestamp; isRead: boolean }

type Told = Pick<Ticket, "id" | "question" | "proposer" | "delivery" | "tags">

// Something that another owner recorded and that may concern somebody. `key` follows from the record alone, so every
// process and every attempt gives the same one. Each failure for good is an occurrence of its own. A retry erases none, and
// what fails and is tried again on its own is none.
export type Occurrence = { key: string; at: Timestamp } & (
  | { type: "ticket_published"; ticket: Told }
  | { type: "commented"; ticket: Told; turn: DiscussionTurn }
  | { type: "ticket_resolved"; ticket: Told; resolution: Resolution }
  | { type: "conclusion_settled"; ticket: Told; resolution: Resolution; admission: AdmissionResult }
  | { type: "intake_failed"; subject: { repository: string; number: number; title: string } | { document: string; version: number }; failure: OperationFailure }
  | { type: "role_changed"; memberId: Id; changedBy: Id; role: "admin" | "member" }
)

// An active member. `since` is the first sign-in, or null for a preset member, who never had one.
export type Recipient = { id: Id; name: string; isAdmin: boolean; since: Timestamp | null }

// What a person chose, as it stands when the notices are made.
export type Choices = {
  isEnabled(personId: Id, kind: NoticeKind): boolean
  // Which of these Topics the person pinned.
  hasPinned(personId: Id, topicId: Id): boolean
}

// Whose inbox, without the kinds that this person may not see now.
export type Viewer = { personId: Id; hidden: NoticeKind[] }
export type InboxQuery = { unread?: boolean; kind?: NoticeKind; limit: number; offset: number }
// `latest` is when the last notice of the whole inbox was made, whatever the filters are. Null for an empty one.
export type InboxPage = { notices: StoredNotice[]; total: number; latest: Timestamp | null }

export interface NotificationStore {
  // The occurrences that nobody was told of, the oldest first, without those that `except` names.
  untold(query: { limit: number; except: string[] }): Promise<Occurrence[]>
  // Records in one transaction that this was told and what `work` makes of it. Null if it was told before, also by
  // another process at the same time. Two of them take turns, and each stands later than everything that is committed.
  // Readers rely on that: a notice that they do not see yet is always made after all that they see.
  tell(occurrence: Occurrence, now: Date, work: (choices: Choices) => Notice[]): Promise<number | null>

  // The page, its total and `latest` are of one moment.
  inbox(viewer: Viewer, query: InboxQuery): Promise<InboxPage>
  latest(viewer: Viewer): Promise<Timestamp | null>
  countUnread(viewer: Viewer): Promise<Partial<Record<NoticeKind, number>>>
  // Null if this person has no such notice.
  setRead(viewer: Viewer, id: Id, readAt: Date | null): Promise<StoredNotice | null>
  // The keys of those Tickets, Beliefs, documents and pull requests that are there now.
  existing(targets: NoticeTarget[]): Promise<ReadonlySet<string>>
  // Returns how many were unread.
  readUntil(viewer: Viewer, before: Timestamp, readAt: Date): Promise<number>

  disabledBy(personId: Id): Promise<NoticeKind[]>
  setPreferences(personId: Id, change: Partial<Record<NoticeKind, boolean>>): Promise<void>
}
