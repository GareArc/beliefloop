import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { HttpMethod, operation, pageQuery } from "./operation"

// The audit log: who signed in, and who did what to the administration of this workspace, for an Admin. It is no Activity.
// That one tells every member what happened to the shared knowledge, and nothing of this.
//
// It reads the record of the settings, which `listSettingsChanges` shows too, together with everything else that is
// recorded. It never holds a secret, a request, the words of another service, or who a refused person was.

export const AuditActorKind = { Member: "member", Operator: "operator", Server: "server", Unknown: "unknown" } as const
export type AuditActorKind = ValueOf<typeof AuditActorKind>

export const AuditActionName = {
  SignedIn: "session.signed_in",
  AccessRefused: "access.refused",
  SetupCodeIssued: "setup.code_issued",
  SetupCodeRedeemed: "setup.code_redeemed",
  SetupCompleted: "setup.completed",
  SignInPrepared: "sign_in.prepared",
  SignInDiscarded: "sign_in.discarded",
  SettingsImported: "settings.imported",
  SettingsUpdated: "settings.updated",
  SettingsReset: "settings.reset",
  SettingsActivated: "settings.activated",
  MemberRegistered: "member.registered",
  RoleChanged: "member.role_changed",
  MemberDisabled: "member.disabled",
  MemberEnabled: "member.enabled",
  GroupCreated: "group.created",
  GroupUpdated: "group.updated",
  GroupDeleted: "group.deleted",
  GroupMemberAdded: "group.member_added",
  GroupMemberRemoved: "group.member_removed",
  RepositoryAdded: "repository.added",
  RepositoryEnabled: "repository.enabled",
  RepositoryDisabled: "repository.disabled",
  RepositorySyncEnabled: "repository.sync_enabled",
  RepositorySyncDisabled: "repository.sync_disabled",
  RepositoryArchived: "repository.archived",
  RepositoryRestored: "repository.restored",
  RepositoryChecked: "repository.checked",
  SyncRequested: "repository.sync_requested",
  BackfillRequested: "repository.backfill_requested",
  PullRequestImported: "pull_request.imported",
  PullRequestRetried: "pull_request.retried",
  DocumentAdded: "document.added",
  DocumentVersionAdded: "document.version_added",
  GuidanceChanged: "document.guidance_changed",
  DocumentRetried: "document.retried",
  PaidCallsPaused: "paid_calls.paused",
  PaidCallsResumed: "paid_calls.resumed",
  WorkTriggered: "work.triggered",
} as const
export type AuditActionName = ValueOf<typeof AuditActionName>

export const AuditTargetKind = {
  Member: "member",
  Group: "group",
  Repository: "repository",
  PullRequest: "pull_request",
  Document: "document",
  Work: "work",
  Operation: "operation",
  Settings: "settings",
  Workspace: "workspace",
} as const
export type AuditTargetKind = ValueOf<typeof AuditTargetKind>

export const AuditOutcomeName = { Started: "started", Applied: "applied", Unchanged: "unchanged", Refused: "refused", Failed: "failed" } as const
export type AuditOutcomeName = ValueOf<typeof AuditOutcomeName>

export const AuditEvent = z.strictObject({
  id: Id,
  at: Timestamp,
  actor: z
    .strictObject({ kind: z.enum(AuditActorKind), memberId: Id.nullable() })
    .describe("`operator` is somebody at the command line of the server, or with a code from there. `unknown` is somebody whom a sign-in or a setup did not let in"),
  action: z.enum(AuditActionName),
  target: z.strictObject({ kind: z.enum(AuditTargetKind), id: Text }).nullable().describe("What it was about: an ID, or the name of a repository, a document, an area of the settings or an operation of this API"),
  outcome: z
    .enum(AuditOutcomeName)
    .describe("Only `applied` changed anything. Of the same change by two servers or by a command at one moment, both can say it. `unchanged`: it was so already. `refused`: a rule kept it from happening. `failed`: it broke off, and a part of it can stand. `started`: nobody recorded how it ended, because it is still going on or the server stopped"),
  reason: Text.nullable().describe("A code that says why it was refused or failed. For a sign-in one of the values of `signInError`"),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(Text)])).describe("Names and safe values that belong to the action, such as `from` and `to` of a role. Never a secret or a text of the request"),
  correlationId: Id.nullable().describe("The same for everything that one request did, and in its answer as `X-Request-Id`. Null for what no request did"),
  endedAt: Timestamp.nullable().describe("Null while it is `started`"),
})
export type AuditEvent = z.infer<typeof AuditEvent>

export const AUDIT_OPERATIONS = {
  listAuditEvents: operation({
    method: HttpMethod.Get,
    path: "/api/settings/audit-events",
    summary: "Who signed in and who changed what about the administration, the last first. Also what was refused or broke off. Every filter narrows the list. For the next page send `nextAfter` as `after`: new events shift nothing",
    access: Access.Admin,
    query: {
      by: Id.optional().describe("The ID of the member who acted"),
      byKind: z.enum(AuditActorKind).optional().describe("The `kind` of the actor"),
      action: z.enum(AuditActionName).optional(),
      outcome: z.enum(AuditOutcomeName).optional(),
      targetKind: z.enum(AuditTargetKind).optional(),
      target: Text.optional().describe("The exact `id` of a target"),
      from: Timestamp.optional().describe("Inclusive"),
      to: Timestamp.optional().describe("Exclusive"),
      after: Id.optional().describe("The ID of an event. Only what follows it in the list"),
      limit: pageQuery.limit,
    },
    response: z.strictObject({ items: z.array(AuditEvent), limit: z.int().positive(), nextAfter: Id.nullable().describe("Null on the last page") }),
  }),
}
