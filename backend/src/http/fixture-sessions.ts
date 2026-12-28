import { ApiError, ApiErrorCode, type Handlers, type MemberSession, type SESSION_OPERATIONS } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

const OWN_SESSIONS = EXAMPLES.listSessions.response.items
const OWN_SIGN_INS = EXAMPLES.listSignIns.response.items
const page = <T>(items: T[], { limit, offset }: { limit: number; offset: number }) => ({ items: items.slice(offset, offset + limit), total: items.length, limit, offset })

// The sessions of the first member in the examples, and one for everybody else. They open nothing, and ending one signs
// nobody out: the members of a fixture are simulated.
export function createFixtureSessions(): Handlers<typeof SESSION_OPERATIONS> {
  const known = new Map<string, MemberSession[]>()
  const ofExample = (viewerId: string) => viewerId === "alex"
  const of = (viewerId: string) => known.get(viewerId) ?? (ofExample(viewerId) ? OWN_SESSIONS : [{ ...OWN_SESSIONS[0]!, id: `session-${viewerId}` }])
  const signInsOf = (viewerId: string) => (ofExample(viewerId) ? OWN_SIGN_INS : [{ ...OWN_SIGN_INS[0]!, sessionId: `session-${viewerId}` }])

  return {
    listSessions: async ({ query, viewerId }) => page(of(viewerId), query),
    async endSession({ params: { sessionId }, viewerId }) {
      if (!signInsOf(viewerId).some(record => record.sessionId === sessionId)) throw new ApiError(ApiErrorCode.NotFound, "The fixture has no such session of yours")
      known.set(viewerId, of(viewerId).filter(({ id }) => id !== sessionId))
      return { ended: sessionId }
    },
    async endOtherSessions({ viewerId }) {
      const [all, kept] = [of(viewerId), of(viewerId).filter(({ isCurrent }) => isCurrent)]
      known.set(viewerId, kept)
      return { ended: all.length - kept.length }
    },
    listSignIns: async ({ query, viewerId }) => page(signInsOf(viewerId), query),
  }
}
