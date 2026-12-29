import type { Id, Timestamp, ValueOf } from "@beliefloop/contracts"

// What an Admin, an operator or a sign-in did, by name. Never rename one: it stands in the records. A change of the
// settings has no name here, because `settings_changes` records it.
export const AuditAction = {
  SignedIn: "session.signed_in",
  AccessRefused: "access.refused",
  SetupCodeIssued: "setup.code_issued",
  SetupCodeRedeemed: "setup.code_redeemed",
  // Prepared and not in use yet. The activation is a change of the settings.
  SignInPrepared: "sign_in.prepared",
  SignInDiscarded: "sign_in.discarded",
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
export type AuditAction = ValueOf<typeof AuditAction>

export const AuditTarget = {
  Member: "member",
  Group: "group",
  Repository: "repository",
  PullRequest: "pull_request",
  Document: "document",
  Work: "work",
  Operation: "operation",
} as const
export type AuditTarget = ValueOf<typeof AuditTarget>

// `unknown` is somebody whom a sign-in or a setup did not let in. Nothing more is recorded about them.
export type AuditActor = { kind: "member"; memberId: Id } | { kind: "operator" } | { kind: "server" } | { kind: "unknown" }

// - started: it began, and nothing recorded how it ended. After a crash that stays, because nobody knows.
// - applied: it was carried out.
// - unchanged: it was so already, for example at a repeated request.
// - refused: a rule kept it from happening, and nothing changed.
// - failed: it broke off. What it did until then can stand.
export type AuditOutcome = "started" | "applied" | "unchanged" | "refused" | "failed"

// Names, numbers and flags that the code chooses one by one. Never pass a request, a text of another service, an address or
// a secret on.
export type AuditDetails = Record<string, string | number | boolean | null>

export type AuditEntry = { actor: AuditActor; action: AuditAction; target: { kind: AuditTarget; id: string } | null; details?: AuditDetails }
export type AuditRecord = Required<AuditEntry> & {
  at: Timestamp
  outcome: AuditOutcome
  // A code of this product.
  reason: string | null
  correlationId: Id | null
  endedAt: Timestamp | null
}
export type AuditEnd = Pick<AuditRecord, "target" | "outcome" | "reason" | "details"> & { endedAt: Timestamp }

export interface AuditStore {
  // Returns the number of the record.
  add(record: AuditRecord): Promise<number>
  // Ends a record that was started. Nothing else is ever changed, and nothing deleted.
  end(id: number, end: AuditEnd): Promise<void>
}

// What the records of the settings and of the shared setup say already. It is read from there and never written twice.
export const RecordedElsewhere = {
  SettingsImported: "settings.imported",
  SettingsUpdated: "settings.updated",
  SettingsReset: "settings.reset",
  SettingsActivated: "settings.activated",
  SetupCompleted: "setup.completed",
} as const
export type AnyAction = AuditAction | ValueOf<typeof RecordedElsewhere>
export type AnyTarget = AuditTarget | "settings" | "workspace"

export type AuditEvent = Omit<AuditRecord, "actor" | "action" | "target" | "details"> & {
  id: Id
  actor: { kind: AuditActor["kind"]; memberId: Id | null }
  action: AnyAction
  target: { kind: AnyTarget; id: string } | null
  details: Record<string, AuditDetails[string] | string[]>
}
export type AuditQuery = {
  memberId?: Id
  actorKind?: AuditActor["kind"]
  action?: AnyAction
  outcome?: AuditOutcome
  targetKind?: AnyTarget
  targetId?: string
  // From this time on, and until just before that one.
  from?: Timestamp
  to?: Timestamp
  // Only what stands after this event in the list.
  after?: Id
  limit: number
}
export interface AuditReader {
  // One list over every record, the last first. Records of the same moment keep one order. Null if there is no such `after`.
  list(query: AuditQuery): Promise<AuditEvent[] | null>
}
