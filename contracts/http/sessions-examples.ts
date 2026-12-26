import type { Examples } from "./examples"
import type { MemberSession, SESSION_OPERATIONS, SignInRecord } from "./sessions"

const present: MemberSession = { id: "session-2", startedAt: "2026-12-20T08:30:00.000Z", expiresAt: "2026-12-27T08:30:00.000Z", isCurrent: true }
const earlier: MemberSession = { id: "session-1", startedAt: "2026-12-18T08:00:00.000Z", expiresAt: "2026-12-25T08:00:00.000Z", isCurrent: false }
const OWN_SESSIONS = [present, earlier]
const OWN_SIGN_INS: SignInRecord[] = [
  { at: present.startedAt, outcome: "applied", reason: null, sessionId: present.id },
  { at: "2026-12-19T17:05:00.000Z", outcome: "refused", reason: "account_disabled", sessionId: null },
  { at: earlier.startedAt, outcome: "applied", reason: null, sessionId: earlier.id },
]

export const SESSION_EXAMPLES: Pick<Examples, keyof typeof SESSION_OPERATIONS> = {
  listSessions: { query: {}, response: { items: OWN_SESSIONS, total: OWN_SESSIONS.length, limit: 50, offset: 0 } },
  endSession: { params: { sessionId: earlier.id }, body: {}, response: { ended: earlier.id } },
  endOtherSessions: { body: {}, response: { ended: 1 } },
  listSignIns: { query: {}, response: { items: OWN_SIGN_INS, total: OWN_SIGN_INS.length, limit: 50, offset: 0 } },
}
