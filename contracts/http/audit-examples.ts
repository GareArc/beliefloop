import type { AUDIT_OPERATIONS, AuditEvent } from "./audit"
import type { Examples } from "./examples"

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const alex = { kind: "member" as const, memberId: "alex" }
const event = (id: string, minute: number, fields: Pick<AuditEvent, "action"> & Partial<AuditEvent>): AuditEvent => ({
  id,
  at: at(minute),
  actor: alex,
  target: null,
  outcome: "applied",
  reason: null,
  details: {},
  correlationId: `request-${minute}`,
  endedAt: at(minute),
  ...fields,
})

// Alex signs in, makes Robin an Admin and adds a repository. The last event broke off with the server and has no end.
const AUDIT_EVENTS: AuditEvent[] = [
  event("audit:7", 40, { action: "work.triggered", target: { kind: "work", id: "collection" }, outcome: "started", endedAt: null }),
  event("audit:6", 30, { action: "repository.added", target: { kind: "repository", id: "acme/gateway" } }),
  event("settings:5", 21, { actor: { kind: "member", memberId: "robin" }, action: "settings.updated", target: { kind: "settings", id: "models" }, outcome: "refused", reason: "conflict", details: { version: null, keys: ["roles"] } }),
  event("audit:5", 15, { action: "member.disabled", target: { kind: "member", id: "alex" }, outcome: "refused", reason: "last_admin" }),
  event("audit:4", 12, { action: "member.role_changed", target: { kind: "member", id: "robin" }, details: { from: "member", to: "admin" } }),
  event("audit:3", 10, { action: "session.signed_in", target: { kind: "member", id: "alex" } }),
  event("audit:2", 5, { actor: { kind: "unknown", memberId: null }, action: "session.signed_in", outcome: "refused", reason: "domain_not_allowed" }),
  event("audit:1", 1, { actor: { kind: "operator", memberId: null }, action: "setup.code_issued", details: { purpose: "bootstrap" }, correlationId: null }),
]

export const AUDIT_EXAMPLES: Pick<Examples, keyof typeof AUDIT_OPERATIONS> = {
  listAuditEvents: { query: {}, response: { items: AUDIT_EVENTS, limit: 50, nextAfter: null } },
}
