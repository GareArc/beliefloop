import { z } from "zod"
import { ActorKind, ActorRef } from "../actor"
import { Belief, BeliefRef } from "../cognition/belief"
import { SourceRef } from "../cognition/source"
import { OperationFailure } from "../failure"
import { Classification, ReviewDelivery } from "../judgment"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { DiscussionTurn } from "../ticket"
import { Permission } from "./access"
import { Member } from "./members"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery, queryFlag } from "./operation"

// Session, findings, discussion and resolution. Owner: M6 behind the workspace service.

// - live: real services and real models.
// - replay: recorded responses of a real run. Nothing is computed and no model is called.
// - fixture: invented examples for development.
// A screen shows the last two visibly.
export const ExecutionMode = { Live: "live", Replay: "replay", Fixture: "fixture" } as const
export type ExecutionMode = ValueOf<typeof ExecutionMode>

// - google: a person signed in. Every deployment uses this.
// - simulated: a preset member of a fixture, a replay or a demonstration. The server never falls back to it.
export const Authentication = { Google: "google", Simulated: "simulated" } as const
export type Authentication = ValueOf<typeof Authentication>

export const Session = z.strictObject({
  mode: z.enum(ExecutionMode),
  // Says where a replay, a fixture or a demonstration comes from. Null in an ordinary live run.
  modeNote: Text.nullable(),
  authentication: z.enum(Authentication),
  workspace: z.strictObject({ id: Id, name: Text }),
  // The signed-in member.
  member: Member,
  // What the role allows. A screen offers a control only if its permission stands here.
  permissions: z.array(z.enum(Permission)),
  // When the sign-in has to be repeated. Null for a simulated member.
  expiresAt: Timestamp.nullable(),
  // When the shared setup was done. Null means that an Admin still has to finish it. `GET /api/setup` says what is left.
  setupCompletedAt: Timestamp.nullable(),
  // When this member acknowledged the personal welcome. Null on the first visit.
  onboardedAt: Timestamp.nullable(),
  // What this build offers, so that a screen can leave out what has no effect.
  features: z.strictObject({ switchWorkspace: z.literal(false), signOut: z.boolean(), push: z.literal(false) }),
  // How often a screen should ask again. It also asks again on focus and after a write.
  pollSeconds: z.int().positive(),
  serverTime: Timestamp,
})
export type Session = z.infer<typeof Session>

// A published Topic that is active. A Ticket can have Tags that are not active yet, and those are left out.
export const TopicRef = z.strictObject({ id: Id, name: Text })
export type TopicRef = z.infer<typeof TopicRef>

export const FindingStatus = { Open: "open", Resolved: "resolved" } as const
export type FindingStatus = ValueOf<typeof FindingStatus>

// What became of the conclusion after the Ticket was closed. None of it reopens the Ticket.
// - pending: waits for the Human Provider or is being read by it.
// - admitted: at least one asserted Belief was stored.
// - empty: the conclusion was read and held no assertion.
// - failed: it ended without a result. `canRetry` says that a person can ask again.
export const ProcessingState = { Pending: "pending", Admitted: "admitted", Empty: "empty", Failed: "failed" } as const
export type ProcessingState = ValueOf<typeof ProcessingState>

export const FindingSummary = z.strictObject({
  id: Id,
  displayId: Text,
  // Serves as the title. The system records no other one.
  question: Text,
  classification: z.enum(Classification),
  // `notify` is a priority finding and `board` an ordinary one. It says nothing about the classification.
  delivery: z.enum(ReviewDelivery),
  proposer: ActorRef,
  publishedAt: Timestamp,
  topics: z.array(TopicRef),
  // Personal to the viewer.
  isRead: z.boolean(),
  status: z.enum(FindingStatus),
  resolvedAt: Timestamp.nullable(),
  // Null while it is open.
  processing: z.enum(ProcessingState).nullable(),
  commentCount: z.int().nonnegative(),
})
export type FindingSummary = z.infer<typeof FindingSummary>

// `last_resolved` puts the last resolved first and the open ones at the end. The others go by the time of publication.
export const FindingSort = { Newest: "newest", Oldest: "oldest", LastResolved: "last_resolved" } as const
export type FindingSort = ValueOf<typeof FindingSort>

// Every filter narrows the list, and one that is left out does nothing. The list and the counts take the same ones.
export const findingFilters = {
  // Every word of it occurs in the question or in the reason, in any case.
  text: Text.optional(),
  delivery: z.enum(ReviewDelivery).optional(),
  classification: z.enum(Classification).optional(),
  status: z.enum(FindingStatus).optional(),
  // Which role asked. No person can.
  proposer: z.enum([ActorKind.Investigator, ActorKind.Skeptic]).optional(),
  // What became of the conclusion. An open one has none, so this lets it through never.
  processing: z.enum(ProcessingState).optional(),
  // Whether the viewer has not read it.
  unread: queryFlag.optional(),
  // Lets nothing through if there is no such active Topic.
  topic: Id.optional(),
  // Whether it has no active Topic.
  untagged: queryFlag.optional(),
  // A member who commented, was mentioned or resolved. One that does not exist is `invalid_input`.
  participant: Id.optional(),
  // Published at or after `from` and before `to`.
  from: Timestamp.optional(),
  to: Timestamp.optional(),
}

const Count = z.int().nonnegative()
export const FindingCounts = z.strictObject({
  total: Count,
  unread: Count,
  priority: Count,
  priorityUnread: Count,
  open: Count,
  resolved: Count,
  difference: Count,
  openQuestion: Count,
})
export type FindingCounts = z.infer<typeof FindingCounts>

// One exact record that the finding or its discussion cites.
export const CitedBeliefView = z.strictObject({
  ref: BeliefRef,
  displayId: Text,
  // `target` and `premise` were adopted when the Ticket was published. `discussion` was cited by a person.
  roles: z.array(z.enum(["target", "premise", "discussion"])).min(1),
  // The revision that was cited, or null if it cannot be found.
  belief: Belief.nullable(),
  // Whether that revision is still the current one and Active.
  isActive: z.boolean(),
  // Its head now, with the reason and the replacement if it was retired. Null if it cannot be found.
  current: Belief.nullable(),
  // What the cited revision cites directly. `location` is where the capture came from, or null if it cannot be found.
  sources: z.array(z.strictObject({ ref: SourceRef, displayId: Text, location: Text.nullable() })),
})
export type CitedBeliefView = z.infer<typeof CitedBeliefView>

export const ProcessingView = z.strictObject({
  state: z.enum(ProcessingState),
  attempts: Count,
  lastFailure: OperationFailure.nullable(),
  nextAttemptAt: Timestamp.nullable(),
  canRetry: z.boolean(),
  // The asserted Beliefs that the conclusion led to, as they were recorded, and the captured transcript. `belief` is null
  // if it cannot be found.
  beliefs: z.array(z.strictObject({ ref: BeliefRef, displayId: Text, belief: Belief.nullable() })),
  sources: z.array(SourceRef),
})
export type ProcessingView = z.infer<typeof ProcessingView>

export const ResolutionView = z.strictObject({
  resolver: ActorRef,
  conclusion: Text,
  // The moment at which the discussion was frozen.
  resolvedAt: Timestamp,
  processing: ProcessingView,
})
export type ResolutionView = z.infer<typeof ResolutionView>

export const TicketDetail = z.strictObject({
  finding: FindingSummary,
  reason: Text,
  // Where the question was asked. `GET /api/judgments/:operationId` shows the analysis. The position of the output is left
  // out, because a gap before it would say that another question was withheld.
  judgment: z.strictObject({ operationId: Id, displayId: Text }),
  // What was adopted when it was published. It never changes.
  target: BeliefRef,
  premises: z.array(BeliefRef),
  sources: z.array(SourceRef),
  cited: z.array(CitedBeliefView),
  // Oldest first. Frozen once `resolution` is there.
  discussion: z.array(DiscussionTurn),
  resolution: ResolutionView.nullable(),
  // False once it is resolved, whatever became of the conclusion.
  canComment: z.boolean(),
})
export type TicketDetail = z.infer<typeof TicketDetail>

const ticketId = { ticketId: Id }
const memberIds = z.array(Id).max(50)

export const WORKSPACE_OPERATIONS = {
  getSession: operation({ method: HttpMethod.Get, path: "/api/session", summary: "The signed-in member with mode, workspace and permissions. `unauthenticated` if nobody is signed in", response: Session }),
  listFindings: operation({
    method: HttpMethod.Get,
    path: "/api/findings",
    summary: "Published findings. The inbox is `delivery=notify`, and its badge counts `unread=true` with it",
    query: { ...findingFilters, sort: z.enum(FindingSort).default(FindingSort.Newest), ...pageQuery },
    response: pageOf(FindingSummary),
  }),
  countFindings: operation({
    method: HttpMethod.Get,
    path: "/api/findings/counts",
    summary: "How many findings the same filters let through, split up",
    query: findingFilters,
    response: FindingCounts,
  }),
  markFindings: operation({
    method: HttpMethod.Put,
    path: "/api/findings/read",
    summary: "Marks findings as read or unread for the viewer. Unknown IDs are ignored",
    body: z.strictObject({ ticketIds: z.array(Id).min(1).max(200), read: z.boolean() }),
    response: z.strictObject({ marked: z.array(Id) }),
  }),
  getTicket: operation({ method: HttpMethod.Get, path: "/api/tickets/:ticketId", summary: "One finding with its discussion and resolution. Reading it marks nothing", params: ticketId, response: TicketDetail }),
  addComment: operation({
    method: HttpMethod.Post,
    path: "/api/tickets/:ticketId/comments",
    errors: [ApiErrorCode.Conflict],
    summary: "Adds one contribution. `conflict` once the Ticket is resolved",
    params: ticketId,
    body: z.strictObject({ text: Text, mentions: memberIds.default([]), references: z.array(BeliefRef).max(20).default([]) }),
    response: TicketDetail,
  }),
  resolveTicket: operation({
    method: HttpMethod.Post,
    path: "/api/tickets/:ticketId/resolution",
    errors: [ApiErrorCode.Conflict],
    summary: "Closes the Ticket for good. The same member and conclusion again returns it, and any other one is a `conflict`",
    params: ticketId,
    body: z.strictObject({ conclusion: Text }),
    response: TicketDetail,
  }),
  retryResolution: operation({
    method: HttpMethod.Post,
    path: "/api/tickets/:ticketId/resolution/retry",
    errors: [ApiErrorCode.Conflict],
    summary: "Reads a conclusion again whose processing failed. Changes nothing in any other state, and is a `conflict` on an open Ticket",
    params: ticketId,
    body: z.strictObject({}),
    response: TicketDetail,
  }),
}
