import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type AUTH_EXCHANGES, Authentication, type Cookies, type ExchangeHandlers, type Principal, SESSION_COOKIE } from "@beliefloop/contracts/http"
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
  // As it is at this moment. `problems` is what an operator has to correct before people can sign in. It names settings and
  // never a value. Before the first setup there is no problem, and nobody has a session.
  state(): Promise<{ isSetupRequired: boolean; problems: string[] }>
  // For the command line alone. Rejects with a text for the operator if this installation needs no such code.
  issueSetupCode(options: { isRecovery: boolean }): Promise<{ code: string; expiresAt: string; address: string }>
}

export const unauthenticated = () => new ApiError(ApiErrorCode.Unauthenticated, "Sign in to continue")

// Nobody can sign in and every operation is refused, because the settings are missing or wrong. The health probe says why.
export function unconfiguredIdentity(problems: string[]): IdentityService {
  const refuse = async () => {
    throw new ApiError(ApiErrorCode.Unavailable, "The sign-in is not configured on this server. An operator finds the reason at /readyz and in the log")
  }
  const status = { authentication: Authentication.Google, initialized: false, codeRedeemed: false, callbackUrl: null, problems }
  return {
    authentication: Authentication.Google,
    authenticate: refuse,
    exchanges: { ...allRefusing(refuse), getSetupStatus: async () => ({ body: status }) },
    publicOrigin: null,
    state: async () => ({ isSetupRequired: false, problems }),
    async issueSetupCode() {
      throw new OperationError(OperationErrorCode.Misconfigured, `Correct these settings and start again: ${problems.join("; ")}`)
    },
  }
}

const allRefusing = (refuse: () => Promise<never>): IdentityService["exchanges"] => ({
  signIn: refuse,
  completeSignIn: refuse,
  signOut: refuse,
  getSetupStatus: refuse,
  redeemSetupCode: refuse,
  getSetupSignIn: refuse,
  saveSetupSignIn: refuse,
  testSetupSignIn: refuse,
  startSetupSignIn: refuse,
  activateSignInSettings: refuse,
})

const SIGNED_OUT = "signed-out"

// A preset member, selected by a header, or the first one. For a fixture, a replay or a demonstration on this machine
// only. Signing out and in works, so that a screen can be tried, and proves nothing.
export function simulatedIdentity(people: People): IdentityService {
  const unsupported = "The members of this server are simulated, and nobody signs in"
  const refuse = async () => {
    throw new ApiError(ApiErrorCode.Unsupported, unsupported)
  }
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
      ...allRefusing(refuse),
      getSetupStatus: async () => ({ body: { authentication: Authentication.Simulated, initialized: true, codeRedeemed: false, callbackUrl: null, problems: [] } }),
      signIn: async ({ query: { returnTo } }) => ({ location: returnTo, cookies: [{ name: SESSION_COOKIE, value: "", maxAgeSeconds: 0 }] }),
      completeSignIn: async () => ({ location: "/" }),
      signOut: async () => ({ cookies: [{ name: SESSION_COOKIE, value: SIGNED_OUT, maxAgeSeconds: 24 * 60 * 60 }] }),
    },
    publicOrigin: null,
    state: async () => ({ isSetupRequired: false, problems: [] }),
    async issueSetupCode() {
      throw new OperationError(OperationErrorCode.UnsupportedCapability, unsupported)
    },
  }
}
