import { z } from "zod"
import { ActorRef } from "../actor"
import { BeliefRef } from "../cognition/belief"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { EVIDENCE_OPERATIONS } from "./evidence"
import { MEMBER_OPERATIONS } from "./members"
import { ApiErrorCode, HttpMethod, ImplementationStatus, operation, pageOf, pageQuery, queryFlag } from "./operation"
import { TOPIC_OPERATIONS } from "./topics"
import { WORKSPACE_OPERATIONS } from "./workspace"

// The personal inbox, the personal preferences and the saved filters. Owner: Workspace. The inbox and what fills it are
// built. The other two are planned.
//
// - Everything belongs to the member of the session. No operation takes the ID of a member, and nobody reads the inbox of
//   somebody else, also no Admin.
// - Whether a notification is read says nothing about its Ticket, and the other way round. `markFindings` keeps the read
//   state of a Ticket. Neither one resolves anything or enters cognition.
// - A notification tells of something that was recorded and that its receiver may open. It never names a private candidate.
// - It appears in the product only. Nothing is sent by mail, chat or push.
// - Pinned Topics are live already: `pinTopic` and `listTopics?pinned=true`.

const status = ImplementationStatus.Planned

// - finding_published: a priority Ticket was published.
// - pinned_topic: a Ticket was published in a Topic that the member pinned.
// - mentioned: somebody named the member in a discussion.
// - ticket_resolved: somebody else resolved a Ticket that the member had commented on.
// - conclusion_admitted: a conclusion of the member led to a Belief.
// - conclusion_failed: a conclusion of the member could not be processed.
// - intake_failed: a document or a pull request could not be processed. Only for an Admin.
// - role_changed: an Admin gave the member another role.
export const NotificationKind = {
  FindingPublished: "finding_published",
  PinnedTopic: "pinned_topic",
  Mentioned: "mentioned",
  TicketResolved: "ticket_resolved",
  ConclusionAdmitted: "conclusion_admitted",
  ConclusionFailed: "conclusion_failed",
  IntakeFailed: "intake_failed",
  RoleChanged: "role_changed",
} as const
export type NotificationKind = ValueOf<typeof NotificationKind>

const shown = {
  label: Text.describe("What to call it, as it was when the notification was made"),
  canOpen: z.boolean().describe("False if it cannot be opened any more, for example a Topic that is not active now. Show the label without a link"),
}
// What to open, named like the parameters of the operation that reads it.
export const NotificationTarget = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ticket"), ticketId: Id, ...shown }),
  z.strictObject({ type: z.literal("belief"), belief: BeliefRef, ...shown }),
  z.strictObject({ type: z.literal("source"), sourceId: Id, ...shown }),
  z.strictObject({ type: z.literal("document"), document: Text, version: z.int().positive().nullable(), ...shown }),
  z.strictObject({ type: z.literal("pull_request"), repository: Text, number: z.int().positive(), ...shown }),
  z.strictObject({ type: z.literal("topic"), topicId: Id, ...shown }),
  z.strictObject({ type: z.literal("member"), memberId: Id, ...shown }),
])
export type NotificationTarget = z.infer<typeof NotificationTarget>

export const Notification = z.strictObject({
  id: Id,
  kind: z.enum(NotificationKind),
  at: Timestamp,
  actor: ActorRef.nullable().describe("Who caused it. Null if it was the server"),
  excerpt: Text.nullable().describe("The words that it is about: a comment, a conclusion or a failure. Null if the label says it all"),
  target: NotificationTarget,
  isRead: z.boolean().describe("Of this notification. The read state of a Ticket is another one"),
})
export type Notification = z.infer<typeof Notification>

const Count = z.int().nonnegative()
export const NotificationCounts = z.strictObject({ unread: Count, byKind: z.record(z.enum(NotificationKind), Count).describe("The unread ones") })
export type NotificationCounts = z.infer<typeof NotificationCounts>

export const NotificationPreferences = z.strictObject({
  inApp: z.record(z.enum(NotificationKind), z.boolean()).describe("Whether something of this kind makes a notification from now on. Those that are there stay. All of them do at first"),
})
export type NotificationPreferences = z.infer<typeof NotificationPreferences>

const doesNotThrow = (check: () => unknown) => {
  try {
    check()
    return true
  } catch {
    return false
  }
}
const isLanguage = (tag: string) => doesNotThrow(() => Intl.getCanonicalLocales(tag))
// An offset such as `+01:00` is no name: it does not know when the clocks change.
const isTimeZone = (name: string) => /^[A-Za-z]/.test(name) && doesNotThrow(() => new Intl.DateTimeFormat("en", { timeZone: name }))

export const Preferences = z.strictObject({
  language: Text.max(35).refine(isLanguage, "must be a language tag such as en or zh-CN").nullable().describe("A language tag, BCP 47. A screen without this language falls back to its own. Null: what the browser prefers"),
  timeZone: Text.max(64).refine(isTimeZone, "must be an IANA name such as Europe/Berlin").nullable().describe("An IANA name such as `Europe/Berlin`. It only changes how a time is shown. Null: that of the browser"),
})
export type Preferences = z.infer<typeof Preferences>

type QueryShape = Record<string, z.ZodType>
type Page = keyof typeof pageQuery
// A value as it stands in the URL. One that the list turns into something else keeps the text that it was made from, and a
// number is a number.
type Saved<S extends z.ZodType> = Exclude<unknown extends z.input<S> ? z.output<S> : z.input<S>, undefined>
type SavedShape<Q extends QueryShape> = { [K in Exclude<keyof Q, Page>]: z.ZodOptional<z.ZodType<Saved<Q[K]>, Saved<Q[K]>>> }
const isWrapped = (schema: z.ZodType): schema is z.ZodOptional<z.ZodType> | z.ZodDefault<z.ZodType> => schema instanceof z.ZodOptional || schema instanceof z.ZodDefault
function textOf(schema: z.ZodType): z.ZodType {
  if (isWrapped(schema)) return textOf(schema.unwrap())
  if (!(schema instanceof z.ZodPipe)) return schema
  return (schema.in instanceof z.ZodNumber ? schema.out : schema.in) as z.ZodType
}

// The filters of a list are those that the list itself takes, so that a saved one can never ask for something else.
function savedQueryOf<const L extends string, Q extends QueryShape>(list: L, { query }: { query: z.ZodObject<Q> }) {
  const shape = Object.entries(query.shape as QueryShape).flatMap(([name, schema]) => (name in pageQuery ? [] : [[name, textOf(schema).optional()]]))
  return z.strictObject({ list: z.literal(list), filters: z.strictObject(Object.fromEntries(shape) as SavedShape<Q>) })
}
export const SavedQuery = z
  .discriminatedUnion("list", [
    savedQueryOf("findings", WORKSPACE_OPERATIONS.listFindings),
    savedQueryOf("beliefs", EVIDENCE_OPERATIONS.listBeliefs),
    savedQueryOf("judgments", EVIDENCE_OPERATIONS.listJudgments),
    savedQueryOf("activity", EVIDENCE_OPERATIONS.listActivity),
    savedQueryOf("topics", TOPIC_OPERATIONS.listTopics),
    savedQueryOf("members", MEMBER_OPERATIONS.searchMembers),
  ])
  .describe("The list and what to ask it for, as the query of that list takes it: `unread` is the text `true`. A page is never saved")
export type SavedQuery = z.infer<typeof SavedQuery>
export type SavedList = SavedQuery["list"]
const SAVED_LISTS = SavedQuery.options.map(option => option.shape.list.value) as [SavedList, ...SavedList[]]

export const SavedFilter = z.strictObject({ id: Id, name: Text, query: SavedQuery, createdAt: Timestamp, updatedAt: Timestamp })
export type SavedFilter = z.infer<typeof SavedFilter>
const FilterName = Text.trim().max(80).describe("No other saved filter of the member for the same list has it, in whatever letter case. `conflict` otherwise")

const filterId = { filterId: Id }

export const NOTIFICATION_OPERATIONS = {
  listNotifications: operation({
    method: HttpMethod.Get,
    path: "/api/me/notifications",
    summary: "The own notifications, the last first. Reading the list marks nothing",
    query: { unread: queryFlag.optional(), kind: z.enum(NotificationKind).optional(), ...pageQuery },
    response: pageOf(Notification).extend({ asOf: Timestamp.describe("The answer knows everything that was made before this moment. Send it as `before` to mark all as read. It follows the last notification of the member and not the clock, so that one that is being made at this moment stays unread") }),
  }),
  countUnreadNotifications: operation({ method: HttpMethod.Get, path: "/api/me/notifications/counts", summary: "How many notifications are unread, for a badge", response: NotificationCounts }),
  markNotificationRead: operation({
    method: HttpMethod.Put,
    path: "/api/me/notifications/:notificationId/read",
    summary: "Marks one as read or unread. Again, it changes nothing. Its Ticket stays as it is. One of somebody else is `not_found`",
    params: { notificationId: Id },
    body: z.strictObject({ read: z.boolean() }),
    response: Notification,
  }),
  markAllNotificationsRead: operation({
    method: HttpMethod.Put,
    path: "/api/me/notifications/read",
    summary: "Marks everything as read that was made before a moment. Again, it changes nothing",
    body: z.strictObject({ before: Timestamp.describe("`asOf` of the list that the member saw, so that nothing is marked that came later. `invalid_input` if it is in the future") }),
    response: z.strictObject({ marked: Count.describe("How many this request changed"), counts: NotificationCounts.describe("What is still unread") }),
  }),

  getNotificationPreferences: operation({ method: HttpMethod.Get, path: "/api/me/notification-preferences", summary: "Which kinds make a notification for the member", response: NotificationPreferences }),
  updateNotificationPreferences: operation({
    method: HttpMethod.Patch,
    path: "/api/me/notification-preferences",
    summary: "Turns kinds on or off for the member. What is left out stays",
    body: z.strictObject({ inApp: z.partialRecord(z.enum(NotificationKind), z.boolean()) }),
    response: NotificationPreferences,
  }),
  getPreferences: operation({ status, method: HttpMethod.Get, path: "/api/me/preferences", summary: "Language and time zone of the member. Null follows the browser, also when that changes", response: Preferences }),
  updatePreferences: operation({
    status,
    method: HttpMethod.Patch,
    path: "/api/me/preferences",
    summary: "Changes the own language or time zone. Null goes back to the browser, and what is left out stays",
    body: Preferences.partial(),
    response: Preferences,
  }),

  listSavedFilters: operation({
    status,
    method: HttpMethod.Get,
    path: "/api/me/filters",
    summary: "The own saved filters by name, for one list or for all",
    query: { list: z.enum(SAVED_LISTS).optional() },
    response: z.strictObject({ filters: z.array(SavedFilter) }),
  }),
  createSavedFilter: operation({
    status,
    method: HttpMethod.Post,
    path: "/api/me/filters",
    summary: "Saves the filters of a list under a name. A filter that names something that is gone later stays, and the list answers as ever",
    errors: [ApiErrorCode.Conflict],
    body: z.strictObject({ name: FilterName, query: SavedQuery }),
    response: SavedFilter,
  }),
  updateSavedFilter: operation({
    status,
    method: HttpMethod.Patch,
    path: "/api/me/filters/:filterId",
    summary: "Renames one or replaces its filters. What is left out stays. `invalid_input` for the filters of another list",
    errors: [ApiErrorCode.Conflict],
    params: filterId,
    body: z.strictObject({ name: FilterName.optional(), query: SavedQuery.optional() }),
    response: SavedFilter,
  }),
  deleteSavedFilter: operation({
    status,
    method: HttpMethod.Delete,
    path: "/api/me/filters/:filterId",
    summary: "Deletes one. `not_found` if it is gone already or belongs to somebody else",
    params: filterId,
    body: z.strictObject({}),
    response: z.strictObject({ deleted: Id }),
  }),
}
