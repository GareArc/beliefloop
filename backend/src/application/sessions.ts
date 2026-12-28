import type { Id } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type Handlers, type Principal, type SESSION_OPERATIONS, SignInError, type SignInRecord } from "@beliefloop/contracts/http"
import type { Sessions } from "../modules/sessions"

// Reads what the audit recorded about the sign-ins of one member. Whoever signs people in writes it.
export interface SignInHistory {
  // The last first. `reason` is as it was recorded.
  page(memberId: Id, page: { limit: number; offset: number }): Promise<{ items: (Omit<SignInRecord, "reason"> & { reason: string | null })[]; total: number }>
  // Whether a sign-in of this member started this session, however long ago it ended.
  started(memberId: Id, sessionId: Id): Promise<boolean>
}

const REASONS: ReadonlySet<string> = new Set(Object.values(SignInError))

// The own sessions of a member. Both ports are null if the members are simulated, because then nobody signs in.
export function createSessionHandlers(ports: { sessions: Sessions; history: SignInHistory } | null): Handlers<typeof SESSION_OPERATIONS> {
  const simulated = () => new ApiError(ApiErrorCode.Unsupported, "The members of this server are simulated and have no sessions")
  // Every principal of a real sign-in has one.
  function sessionOf({ sessionId }: Principal): Id {
    if (sessionId === undefined) throw simulated()
    return sessionId
  }

  return {
    async listSessions({ query, principal, viewerId }) {
      if (!ports) return { items: [], total: 0, ...query }
      const current = sessionOf(principal)
      const { items, total } = await ports.sessions.listOf(viewerId, { current, ...query })
      return { items: items.map(({ publicId: id, createdAt: startedAt, expiresAt }) => ({ id, startedAt, expiresAt, isCurrent: id === current })), total, ...query }
    },
    async endSession({ params: { sessionId }, viewerId }) {
      if (!ports) throw simulated()
      // The row of an ended session is gone. Only a recorded sign-in still tells that it was a session of this member.
      const isOwn = (await ports.sessions.endOf(viewerId, sessionId)) || (await ports.history.started(viewerId, sessionId))
      if (!isOwn) throw new ApiError(ApiErrorCode.NotFound, "You have no such session")
      return { ended: sessionId }
    },
    async endOtherSessions({ principal, viewerId }) {
      if (!ports) throw simulated()
      return { ended: await ports.sessions.endOthers(viewerId, sessionOf(principal)) }
    },
    async listSignIns({ query, viewerId }) {
      if (!ports) return { items: [], total: 0, ...query }
      const { items, total } = await ports.history.page(viewerId, query)
      return { items: items.map(({ reason, ...record }) => ({ ...record, reason: reason !== null && REASONS.has(reason) ? (reason as SignInError) : null })), total, ...query }
    },
  }
}
