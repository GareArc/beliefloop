import { ApiError, ApiErrorCode, type AUTH_EXCHANGES, Authentication, type Cookies, type ExchangeHandlers, type Principal, SESSION_COOKIE } from "../../contracts/http"
import type { People } from "./people"

// Who sent a request. Exactly one identity service is bound when the application is composed, and nothing changes it
// later. There is no fallback from one to another.
export type IdentityService = {
  authentication: Authentication
  // Rejects with `unauthenticated` if nobody is signed in.
  authenticate(credentials: { cookies: Cookies; simulatedMember: string | null }): Promise<Principal>
  exchanges: ExchangeHandlers<typeof AUTH_EXCHANGES>
  // See `ApiOptions`.
  publicOrigin: string | null
  // What an operator has to correct before anybody can sign in. Names settings and never a value.
  problems: string[]
}

export const unauthenticated = () => new ApiError(ApiErrorCode.Unauthenticated, "Sign in to continue")

// Nobody can sign in and every operation is refused, because the settings are missing or wrong. The health probe says why.
export function unconfiguredIdentity(problems: string[]): IdentityService {
  const refuse = async () => {
    throw new ApiError(ApiErrorCode.Unavailable, "The sign-in is not configured on this server. An operator finds the reason at /readyz and in the log")
  }
  return { authentication: Authentication.Google, authenticate: refuse, exchanges: { signIn: refuse, completeSignIn: refuse, signOut: refuse }, publicOrigin: null, problems }
}

const SIGNED_OUT = "signed-out"

// A preset member, selected by a header, or the first one. For a fixture, a replay or a demonstration on this machine
// only. Signing out and in works, so that a screen can be tried, and proves nothing.
export function simulatedIdentity(people: People): IdentityService {
  return {
    authentication: Authentication.Simulated,
    async authenticate({ cookies, simulatedMember }) {
      if (cookies[SESSION_COOKIE] === SIGNED_OUT) throw unauthenticated()
      const member = simulatedMember === null ? (await people.directory()).members[0] : await people.find(simulatedMember)
      if (!member) throw new ApiError(ApiErrorCode.InvalidInput, "There is no such simulated member")
      if (!member.isActive) throw unauthenticated()
      return { memberId: member.id, role: member.role, expiresAt: null }
    },
    exchanges: {
      signIn: async ({ query: { returnTo } }) => ({ location: returnTo, cookies: [{ name: SESSION_COOKIE, value: "", maxAgeSeconds: 0 }] }),
      completeSignIn: async () => ({ location: "/" }),
      signOut: async () => ({ cookies: [{ name: SESSION_COOKIE, value: SIGNED_OUT, maxAgeSeconds: 24 * 60 * 60 }] }),
    },
    publicOrigin: null,
    problems: [],
  }
}
