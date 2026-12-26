import { OperationError, OperationErrorCode } from "../../contracts"
import { ApiError, ApiErrorCode, type AUTH_EXCHANGES, Authentication, type Cookies, type ExchangeHandlers, type ExchangeResult, SETUP_COOKIE, type SetupProgress, SetupPurpose } from "../../contracts/http"
import { domainOf } from "../modules/members"
import { type Candidate, type GoogleClient, type OpenChange, readSignIn, type SignInChanges, type SignInSettings } from "../modules/sign-in"
import type { Clock } from "../shared/clock"
import type { Log } from "../shared/log"
import { type IdentityProvider, testConnection } from "./identity-provider"
import type { IdentityService } from "./identity"
import { KEY_REQUIRED } from "./sign-in-start"

export const SETUP_PATH = "/api/auth/setup"
// Wrong codes that one server takes per minute. Nobody guesses a code in any case, so this only keeps the load small.
const WRONG_CODES = 20
const WINDOW_MS = 60_000

export const keyRequired = () => new OperationError(OperationErrorCode.Misconfigured, KEY_REQUIRED)

// The secret that the server has for this very client. The secret of one client is of no use for another one.
export const secretFor = (clientId: string, known: (GoogleClient | null | undefined)[]): string | undefined => known.find(client => client?.clientId === clientId)?.clientSecret

type SetupExchanges = Pick<ExchangeHandlers<typeof AUTH_EXCHANGES>, "getSetupStatus" | "redeemSetupCode" | "getSetupSignIn" | "saveSetupSignIn" | "testSetupSignIn" | "startSetupSignIn">

export type SetupPorts = {
  provider: Pick<IdentityProvider, "check">
  settings: SignInSettings
  changes: SignInChanges | null
  clock: Clock
  log: Log
  state: IdentityService["state"]
  start(change: OpenChange, candidate: Candidate, returnTo: string): Promise<ExchangeResult>
  callbackUrl: string
  // Where a person enters the code.
  address: string
}

// The first setup of an installation, and the recovery of one that nobody can sign in to. Both begin with a code from the
// command line of the server, and nothing over HTTP can replace it.
export function createSetup({ provider, settings, changes, clock, log, state, start, callbackUrl, address }: SetupPorts): { exchanges: SetupExchanges; issueCode: IdentityService["issueSetupCode"] } {
  const isInitialized = async () => (await readSignIn(settings)).status !== "absent"
  // A first setup is over once there are settings, whoever still holds a claim.
  const isOver = async ({ purpose }: OpenChange) => purpose === SetupPurpose.Bootstrap && (await isInitialized())

  async function claimOf(cookies: Cookies): Promise<OpenChange | null> {
    const claim = cookies[SETUP_COOKIE]
    const change = claim && changes ? await changes.claimedBy(claim) : null
    return change && !(await isOver(change)) ? change : null
  }
  async function requireClaim(cookies: Cookies): Promise<OpenChange> {
    const change = await claimOf(cookies)
    if (!change) throw new ApiError(ApiErrorCode.Unauthenticated, "Redeem a setup code first. An operator creates one at the command line of the server")
    return change
  }
  async function requireStaged(cookies: Cookies): Promise<{ change: OpenChange; candidate: Candidate }> {
    const change = await requireClaim(cookies)
    if (!change.candidate) throw new ApiError(ApiErrorCode.Conflict, "Save the client, the domain and the first Admin before")
    return { change, candidate: change.candidate }
  }
  function progressOf({ purpose, expiresAt, candidate }: OpenChange): SetupProgress {
    const signIn = candidate && { clientId: candidate.clientId, allowedDomain: candidate.allowedDomain, adminEmail: candidate.adminEmail! }
    return { purpose: purpose as SetupPurpose, expiresAt, signIn }
  }

  let wrong = { since: 0, count: 0 }
  function countWrong(): void {
    const now = clock.now().getTime()
    wrong = now - wrong.since < WINDOW_MS ? { ...wrong, count: wrong.count + 1 } : { since: now, count: 1 }
  }
  const isExhausted = () => wrong.count >= WRONG_CODES && clock.now().getTime() - wrong.since < WINDOW_MS

  return {
    async issueCode({ isRecovery }) {
      if (!changes) throw keyRequired()
      if ((await isInitialized()) !== isRecovery) {
        const message = isRecovery ? "This installation is not set up yet. Run `setup-code` without --recover" : "This installation is set up already. If nobody can sign in any more, run `setup-code --recover`"
        throw new OperationError(OperationErrorCode.InvalidInput, message)
      }
      const issued = await changes.issueCode(isRecovery ? SetupPurpose.Recovery : SetupPurpose.Bootstrap)
      return { ...issued, address }
    },

    exchanges: {
      async getSetupStatus({ cookies }) {
        const [{ isSetupRequired, problems }, claim] = [await state(), await claimOf(cookies)]
        return { body: { authentication: Authentication.Google, initialized: !isSetupRequired, codeRedeemed: claim !== null, callbackUrl, problems } }
      },

      async redeemSetupCode({ body: { code } }) {
        if (!changes) throw keyRequired()
        if (isExhausted()) throw new ApiError(ApiErrorCode.Unavailable, "Too many wrong codes. Wait a minute")
        const redeemed = await changes.redeem(code)
        if (!redeemed || (await isOver(redeemed.change))) {
          countWrong()
          log("setup_code_refused")
          throw new ApiError(ApiErrorCode.Forbidden, "This code is wrong, was used before, is too old, or a later one replaced it. An operator creates another one at the command line of the server")
        }
        const { claim, change } = redeemed
        log("setup_code_redeemed", { purpose: change.purpose })
        const maxAgeSeconds = Math.floor((Date.parse(change.expiresAt) - clock.now().getTime()) / 1000)
        return { body: progressOf(change), cookies: [{ name: SETUP_COOKIE, value: claim, maxAgeSeconds, path: SETUP_PATH }] }
      },

      getSetupSignIn: async ({ cookies }) => ({ body: progressOf(await requireClaim(cookies)) }),

      async saveSetupSignIn({ body: { clientId, clientSecret: given, allowedDomain, adminEmail }, cookies }) {
        const change = await requireClaim(cookies)
        if (domainOf(adminEmail) !== allowedDomain) throw new ApiError(ApiErrorCode.InvalidInput, "adminEmail must be an address of allowedDomain")
        const current = await readSignIn(settings)
        const clientSecret = given?.value ?? secretFor(clientId, [change.candidate, current.status === "usable" ? current.client : null])
        if (clientSecret === undefined) throw new ApiError(ApiErrorCode.InvalidInput, "clientSecret is required, because the server has none for this client")
        const staged = await changes!.stage(change, { clientId, clientSecret, allowedDomain, adminEmail })
        if (!staged) throw new ApiError(ApiErrorCode.Conflict, "This setup is over. An operator creates another code")
        return { body: progressOf(staged) }
      },

      testSetupSignIn: async ({ cookies }) => ({ body: await testConnection(provider, (await requireStaged(cookies)).candidate, clock) }),

      async startSetupSignIn({ query: { returnTo }, cookies }) {
        const { change, candidate } = await requireStaged(cookies)
        return start(change, candidate, returnTo)
      },
    },
  }
}
