import {
  ApiError,
  ApiErrorCode,
  type AUTH_EXCHANGES,
  Authentication,
  type ConnectionTest,
  type Cookies,
  type ExchangeHandlers,
  type Handlers,
  MemberRole,
  type SetupProgress,
  SETUP_COOKIE,
  type SIGN_IN_OPERATIONS,
  SignInError,
  SIGN_IN_ERROR_PARAM,
  type SignInSettings,
} from "@beliefloop/contracts/http"
import { EXAMPLES, EXCHANGE_EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"
import type { ApiOptions } from "./api"

type Exchanges = ExchangeHandlers<typeof AUTH_EXCHANGES>
type Authenticate = ApiOptions<typeof AUTH_EXCHANGES>["authenticate"]
export type FixtureSignInOptions = {
  // The simulated identity that answers once the setup is done.
  identity: { authenticate: Authenticate; exchanges: Exchanges }
  // Starts before the first setup, where nobody has a session.
  isSetupRequired?: boolean
}

export const FIXTURE_CODE = EXCHANGE_EXAMPLES.redeemSetupCode.body.code
const CLAIM = "invented-setup-claim"
const DAY_MS = 24 * 60 * 60_000
const failed = (code: ApiErrorCode, message: string) => new ApiError(code, message)

// The setup and the replacement of the sign-in for work on screens. It keeps what is entered until it stops, and asks
// nobody: whoever is sent to Google comes back at once as the right person. A client secret that begins with `wrong`
// is refused, so that a screen can show that too.
export function createFixtureSignIn({ identity, isSetupRequired = false }: FixtureSignInOptions): { authenticate: Authenticate; exchanges: Exchanges; handlers: Handlers<typeof SIGN_IN_OPERATIONS> } {
  const accepted = EXCHANGE_EXAMPLES.testSetupSignIn.response
  const refused = NAMED_EXAMPLES.testSignInSettings!.responses!.refused!.value as ConnectionTest
  type Staged = NonNullable<SetupProgress["signIn"]> & { secret: string }

  let settings: SignInSettings = EXAMPLES.getSignInSettings.response
  // By client. Nothing is set before the first setup.
  const secrets = new Map(isSetupRequired ? [] : [[settings.clientId, "invented-client-secret"]])
  let isInitialized = !isSetupRequired
  let progress: SetupProgress | null = null
  let staged: Staged | null = null
  let isCodeUsed = false

  const isWrong = (secret: string) => secret.startsWith("wrong")
  const test = (secret: string): ConnectionTest => ({ ...(isWrong(secret) ? refused : accepted), testedAt: new Date().toISOString() })
  const refusal = (returnTo: string) => ({ location: `${returnTo}${returnTo.includes("?") ? "&" : "?"}${SIGN_IN_ERROR_PARAM}=${SignInError.Failed}` })

  function claimOf(cookies: Cookies): SetupProgress {
    if (cookies[SETUP_COOKIE] !== CLAIM || !progress) throw failed(ApiErrorCode.Unauthenticated, "Redeem a setup code first")
    return progress
  }
  function stagedOf(cookies: Cookies): Staged {
    claimOf(cookies)
    if (!staged) throw failed(ApiErrorCode.Conflict, "Save the client, the domain and the first Admin before")
    return staged
  }
  function secretOf(clientId: string, given: { value: string } | undefined): string {
    const secret = given?.value ?? secrets.get(clientId)
    if (secret === undefined) throw failed(ApiErrorCode.InvalidInput, "clientSecret is required, because the server has none for this client")
    return secret
  }
  function activate({ clientId, allowedDomain }: Pick<SignInSettings, "clientId" | "allowedDomain">, updatedBy: string | null): void {
    settings = { ...settings, version: settings.version + 1, origin: "stored", updatedAt: new Date().toISOString(), updatedBy, clientId, allowedDomain, prepared: null }
  }

  const authenticate: Authenticate = async request => {
    if (!isInitialized) throw failed(ApiErrorCode.Unauthenticated, "Nobody can sign in before the first setup")
    return identity.authenticate(request)
  }

  return {
    authenticate,
    exchanges: {
      ...identity.exchanges,
      getSetupStatus: async ({ cookies }) => ({
        body: { authentication: Authentication.Simulated, initialized: isInitialized, codeRedeemed: progress !== null && cookies[SETUP_COOKIE] === CLAIM, callbackUrl: settings.callbackUrl, problems: [] },
      }),
      async redeemSetupCode({ body: { code } }) {
        if (isInitialized || isCodeUsed || code !== FIXTURE_CODE) throw failed(ApiErrorCode.Forbidden, "This code is wrong, was used before, is too old, or a later one replaced it")
        isCodeUsed = true
        const seconds = 90 * 60
        progress = { purpose: "bootstrap", expiresAt: new Date(Date.now() + seconds * 1000).toISOString(), signIn: null }
        return { body: progress, cookies: [{ name: SETUP_COOKIE, value: CLAIM, maxAgeSeconds: seconds, path: "/api/auth/setup" }] }
      },
      getSetupSignIn: async ({ cookies }) => ({ body: claimOf(cookies) }),
      async saveSetupSignIn({ body: { clientSecret, ...signIn }, cookies }) {
        const claimed = claimOf(cookies)
        if (!signIn.adminEmail.toLowerCase().endsWith(`@${signIn.allowedDomain}`)) throw failed(ApiErrorCode.InvalidInput, "adminEmail must be an address of allowedDomain")
        staged = { ...signIn, secret: clientSecret?.value ?? (staged?.clientId === signIn.clientId ? staged.secret : secretOf(signIn.clientId, undefined)) }
        progress = { ...claimed, signIn }
        return { body: progress }
      },
      testSetupSignIn: async ({ cookies }) => ({ body: test(stagedOf(cookies).secret) }),
      async startSetupSignIn({ query: { returnTo }, cookies }) {
        const { clientId, allowedDomain, secret } = stagedOf(cookies)
        if (isWrong(secret)) return refusal(returnTo)
        settings = { ...settings, version: 0 }
        secrets.set(clientId, secret)
        activate({ clientId, allowedDomain }, null)
        ;[isInitialized, progress, staged] = [true, null, null]
        return { location: returnTo, cookies: [{ name: SETUP_COOKIE, value: "", maxAgeSeconds: 0, path: "/api/auth/setup" }] }
      },
      async activateSignInSettings({ query: { returnTo }, cookies }) {
        // A navigation carries no header, so this is the first member, as after every sign-in here.
        const { memberId, role } = await authenticate({ cookies, simulatedMember: null })
        if (role !== MemberRole.Admin) throw failed(ApiErrorCode.Forbidden, "Only an Admin may do this")
        const { prepared } = settings
        if (!prepared) throw failed(ApiErrorCode.Conflict, "Nothing is prepared")
        if (isWrong(secrets.get(prepared.clientId)!)) return refusal(returnTo)
        activate(prepared, memberId)
        return { location: returnTo }
      },
    },
    handlers: {
      getSignInSettings: async () => settings,
      async prepareSignInSettings({ body: { expectedVersion, validateOnly, clientId, clientSecret, allowedDomain }, viewerId }) {
        if (expectedVersion !== settings.version) throw failed(ApiErrorCode.Conflict, "Somebody changed the sign-in settings meanwhile. Fetch them again")
        const secret = secretOf(clientId, clientSecret)
        const now = Date.now()
        const next = { ...settings, prepared: { clientId, allowedDomain, baseVersion: expectedVersion, preparedAt: new Date(now).toISOString(), preparedBy: viewerId, expiresAt: new Date(now + DAY_MS).toISOString() } }
        if (validateOnly) return next
        secrets.set(clientId, secret)
        return (settings = next)
      },
      async testSignInSettings({ body: { subject } }) {
        const { clientId } = subject === "active" ? settings : (settings.prepared ?? {})
        if (!clientId) throw failed(ApiErrorCode.Conflict, "Nothing is prepared")
        return test(secrets.get(clientId)!)
      },
      discardSignInSettings: async () => (settings = { ...settings, prepared: null }),
    },
  }
}
