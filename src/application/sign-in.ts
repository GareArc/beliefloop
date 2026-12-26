import { z } from "zod"
import { type Id, OperationError, OperationErrorCode } from "../../contracts"
import { Access, ApiError, ApiErrorCode, AUTH_EXCHANGES, Authentication, type CookieChange, type ExchangeResult, isAllowed, SESSION_COOKIE, SETUP_COOKIE, SIGN_IN_ERROR_PARAM, SignInError } from "../../contracts/http"
import { type Audit, AuditAction, AuditTarget } from "../modules/audit"
import { type Members, register, registerAdmin } from "../modules/members"
import type { Sessions } from "../modules/sessions"
import { type Activate, AttemptSecrets, type Candidate, ChangePurpose, type GoogleClient, type IdentityProvider, IdentityProviderError, type OpenChange, type ProvenClaims, ProviderProblem, readSignIn, refusalOf, type SignInChanges, type SignInSettings } from "../modules/sign-in"
import type { Clock } from "../shared/clock"
import type { Log } from "../shared/log"
import { type IdentityService, unauthenticated } from "./identity"
import { createSetup, SETUP_PATH } from "./sign-in-setup"

// What a sign-in began with: a version of the settings, or a change that is not in use yet. Its answer counts only if that
// is still the same, so no sign-in begins with one client and ends with another.
const Basis = z.union([z.strictObject({ version: z.number() }), z.strictObject({ changeId: z.string(), revision: z.string() })])
type Basis = z.infer<typeof Basis>
const Attempt = AttemptSecrets.extend({ basis: Basis, returnTo: z.string(), startedAt: z.number() })

export interface Seal {
  close(text: string): string
  // Null unless this key closed exactly this.
  open(sealed: string): string | null
}

export type SignInPorts = {
  provider: IdentityProvider
  members: Pick<Members, "signIn" | "find" | "isEligible" | "adminProblem">
  sessions: Sessions
  settings: SignInSettings
  // Null if the server has no key for secrets. Then nothing can be set up or changed.
  changes: SignInChanges | null
  activate: Activate
  audit: Audit
  seal: Seal
  clock: Clock
  log: Log
  publicOrigin: string
}

export const ATTEMPT_COOKIE = "beliefloop_sign_in"
export const ATTEMPT_LIFETIME_MS = 10 * 60_000
const ATTEMPT_PATH = "/api/auth/google"
export const CALLBACK_PATH = AUTH_EXCHANGES.completeSignIn.path

const UNREADABLE = "The stored client secret of Google cannot be read with this SETTINGS_ENCRYPTION_KEY. Set the key that stored it and start again, or run `setup-code --recover` at the command line of the server"
const NO_ADMIN = "No active account of the allowed domain is an Admin. Run `setup-code --recover` at the command line of the server"

const identityIn = ({ issuer, subject, email: written, name, avatarUrl }: ProvenClaims) => {
  const email = written.toLowerCase()
  return { issuer, subject, email, name: name ?? email, avatarUrl }
}

// Google accounts of one Workspace domain, with server-side sessions. A person who never finishes a sign-in leaves
// nothing on the server: the attempt lives in a sealed cookie of a few minutes.
//
// Every step reads the settings as they are committed at that moment, so a change needs no restart.
export function createSignIn(ports: SignInPorts): IdentityService {
  const { provider, members, sessions, settings, changes, activate, audit, seal, clock, log, publicOrigin } = ports
  const attemptCookie = (value: string, maxAgeSeconds: number): CookieChange => ({ name: ATTEMPT_COOKIE, value, maxAgeSeconds, path: ATTEMPT_PATH })
  const sessionCookie = (value: string, maxAgeSeconds: number): CookieChange => ({ name: SESSION_COOKIE, value, maxAgeSeconds })

  // An absolute address of this server, whatever `returnTo` holds. An outcome of an earlier sign-in is taken out of it.
  function addressOf(returnTo: string, error?: SignInError): string {
    const url = new URL(publicOrigin + returnTo)
    if (url.searchParams.has(SIGN_IN_ERROR_PARAM)) url.searchParams.delete(SIGN_IN_ERROR_PARAM)
    if (error) url.search += `${url.search ? "&" : "?"}${SIGN_IN_ERROR_PARAM}=${error}`
    return url.href
  }

  const signedIn = (memberId: Id) =>
    audit.settled({ actor: { kind: "member", memberId }, action: AuditAction.SignedIn, target: { kind: AuditTarget.Member, id: memberId }, outcome: "applied" })

  // `memberId` only if Google proved the identity of this account. Nothing else is recorded about the person.
  async function refused(returnTo: string, code: SignInError, memberId: Id | null = null): Promise<ExchangeResult> {
    await audit.refused({ actor: { kind: "unknown" }, action: AuditAction.SignedIn, target: memberId === null ? null : { kind: AuditTarget.Member, id: memberId } }, code)
    log("sign_in_refused", { code })
    return { location: addressOf(returnTo, code), cookies: [attemptCookie("", 0)] }
  }

  // The browser is on its way, so it gets back to the application whatever happens.
  function failed(returnTo: string, error: unknown): Promise<ExchangeResult> {
    const reason = error instanceof IdentityProviderError ? error.problem : error instanceof OperationError ? error.code : "defect"
    log("sign_in_failed", { reason })
    return refused(returnTo, SignInError.Failed)
  }

  function openAttempt(sealed: string | undefined) {
    const text = sealed ? seal.open(sealed) : null
    // An earlier version of this server may have closed it.
    const { data: attempt } = Attempt.safeParse(text === null ? null : JSON.parse(text))
    return attempt && clock.now().getTime() - attempt.startedAt < ATTEMPT_LIFETIME_MS ? attempt : null
  }

  async function start(client: GoogleClient, basis: Basis, returnTo: string): Promise<ExchangeResult> {
    try {
      const { location, secrets } = await provider.begin(client)
      const attempt: z.infer<typeof Attempt> = { ...secrets, basis, returnTo, startedAt: clock.now().getTime() }
      return { location, cookies: [attemptCookie(seal.close(JSON.stringify(attempt)), ATTEMPT_LIFETIME_MS / 1000)] }
    } catch (error) {
      return failed(returnTo, error)
    }
  }
  const startWith = ({ id }: OpenChange, candidate: Candidate, returnTo: string) => start(candidate, { changeId: id, revision: candidate.revision }, returnTo)

  // The browser has a new session. The one that it had before ends.
  async function entered({ token, expiresAt }: { token: string; expiresAt: string }, returnTo: string, earlier: string | undefined, more: CookieChange[] = []): Promise<ExchangeResult> {
    if (earlier) await sessions.end(earlier)
    const seconds = Math.floor((Date.parse(expiresAt) - clock.now().getTime()) / 1000)
    return { location: addressOf(returnTo), cookies: [sessionCookie(token, seconds), attemptCookie("", 0), ...more] }
  }

  type Prove = (client: GoogleClient) => Promise<ProvenClaims>

  async function enter(version: number, returnTo: string, prove: Prove, earlier: string | undefined): Promise<ExchangeResult> {
    const current = await readSignIn(settings)
    if (current.status !== "usable" || current.version !== version) return refused(returnTo, SignInError.Expired)
    const claims = await prove(current.client)
    const refusal = refusalOf(claims, current.client.allowedDomain)
    if (refusal) return refused(returnTo, refusal)
    const account = await members.signIn(identityIn(claims))
    // The second check is the one that holds if an Admin disables the account at this moment.
    const session = account.isActive ? await sessions.start(account.id, signedIn(account.id)) : null
    if (!session) return refused(returnTo, SignInError.AccountDisabled, account.id)
    log("sign_in_completed", { memberId: account.id })
    return entered(session, returnTo, earlier)
  }

  // Puts the candidate in use, with its Admin and their session, or changes nothing at all.
  async function enterWith(changeId: string, revision: string, returnTo: string, prove: Prove, earlier: string | undefined): Promise<ExchangeResult> {
    const change = (await changes?.find(changeId)) ?? null
    const candidate = change?.candidate
    if (!change || candidate?.revision !== revision) return refused(returnTo, SignInError.Expired)
    const claims = await prove(candidate)
    const identity = identityIn(claims)
    const refusal = refusalOf(claims, candidate.allowedDomain) ?? (candidate.adminEmail !== null && candidate.adminEmail !== identity.email ? SignInError.WrongAccount : null)
    if (refusal) return refused(returnTo, refusal)

    const { purpose, createdBy, sealed } = change
    const actor = createdBy === null ? ({ kind: "operator" } as const) : ({ kind: "member", memberId: createdBy } as const)
    const { version, secrets } = await settings.current()
    const { clientId, clientSecret, allowedDomain, baseVersion } = candidate
    const { write } = await settings.prepare({
      actor,
      // A first setup finds nothing. A recovery replaces whatever stands there.
      expectedVersion: purpose === ChangePurpose.Bootstrap ? 0 : (baseVersion ?? version),
      values: { clientId, allowedDomain, bootstrapAdminEmail: null },
      secrets: secrets.clientSecret === clientSecret ? {} : { clientSecret: { action: "replace", value: clientSecret } },
      action: "activated",
    })
    const now = clock.now().toISOString()
    const result = await activate(async ({ accounts, ...steps }): Promise<SignInError | { memberId: string; token: string; expiresAt: string; ended: number }> => {
      if (!(await steps.isOpen({ id: changeId, candidate: sealed }, now))) return SignInError.Expired
      if (createdBy !== null) {
        const known = await accounts.findByIdentity(identity)
        // Also an Admin who lost the role meanwhile.
        if (known?.id !== createdBy || known.role !== "admin") return SignInError.WrongAccount
        if (!known.isActive) return SignInError.AccountDisabled
      }
      if (!(await steps.writeSettings(write))) return SignInError.SettingsChanged
      const { id: memberId } = await (createdBy === null ? registerAdmin : register)(accounts, identity, now, { actor, audit })
      await steps.finish(changeId, now)
      const ended = await steps.endSessionsOutside(allowedDomain)
      const { token, session } = sessions.issue(memberId)
      await steps.addSession(session, signedIn(memberId))
      return { memberId, token, expiresAt: session.expiresAt, ended }
    })
    if (typeof result === "string") return refused(returnTo, result, result === SignInError.AccountDisabled ? createdBy : null)
    const { memberId, ended } = result
    log("sign_in_activated", { purpose, version: write.next.version, keys: write.record.keys, memberId })
    if (ended > 0) log("sessions_ended", { count: ended, reason: "The allowed domain does not cover these accounts" })
    return entered(result, returnTo, earlier, createdBy === null ? [{ name: SETUP_COOKIE, value: "", maxAgeSeconds: 0, path: SETUP_PATH }] : [])
  }

  const authenticate: IdentityService["authenticate"] = async ({ cookies }) => {
    // Reads the session and the account each time, so that a disabled account or another role acts at once.
    const token = cookies[SESSION_COOKIE]
    const session = token ? await sessions.find(token) : null
    const account = session && (await members.find(session.memberId))
    if (!account || !(await members.isEligible(account))) {
      // A sign-in that was under way when the domain changed can have started it.
      if (session) await sessions.end(token!)
      throw unauthenticated()
    }
    return { memberId: account.id, role: account.role, expiresAt: session!.expiresAt, sessionId: session!.publicId }
  }

  async function state() {
    const { status } = await readSignIn(settings)
    if (status === "absent") return { isSetupRequired: true, problems: [] }
    return { isSetupRequired: false, problems: [...(status === "unusable" ? [UNREADABLE] : []), ...((await members.adminProblem()) ? [NO_ADMIN] : [])] }
  }
  const setup = createSetup({ provider, settings, changes, audit, clock, log, state, start: startWith, callbackUrl: publicOrigin + CALLBACK_PATH, address: `${publicOrigin}/setup` })

  return {
    authentication: Authentication.Google,
    publicOrigin,
    state,
    issueSetupCode: setup.issueCode,
    authenticate,

    exchanges: {
      ...setup.exchanges,

      async signIn({ query: { returnTo } }) {
        try {
          const current = await readSignIn(settings)
          if (current.status === "absent") return refused(returnTo, SignInError.SetupRequired)
          if (current.status === "unusable") throw new OperationError(OperationErrorCode.Misconfigured, UNREADABLE)
          return await start(current.client, { version: current.version }, returnTo)
        } catch (error) {
          return failed(returnTo, error)
        }
      },

      async activateSignInSettings({ query: { returnTo }, cookies }) {
        const principal = await authenticate({ cookies, simulatedMember: null })
        if (!isAllowed(principal, Access.Admin)) throw new ApiError(ApiErrorCode.Forbidden, "Only an Admin may do this")
        const change = await changes?.prepared()
        if (!change?.candidate) throw new ApiError(ApiErrorCode.Conflict, "Nothing is prepared")
        if (change.createdBy !== principal.memberId) throw new ApiError(ApiErrorCode.Forbidden, "Another Admin prepared this. Prepare it again to activate it yourself")
        return startWith(change, change.candidate, returnTo)
      },

      async completeSignIn({ query: { code, state, error, iss }, cookies }) {
        const attempt = openAttempt(cookies[ATTEMPT_COOKIE])
        if (!attempt || state !== attempt.state) return refused("/", SignInError.Expired)
        const { returnTo, startedAt: _, basis, ...secrets } = attempt
        if (error !== undefined) return refused(returnTo, SignInError.Cancelled)
        const prove: Prove = async client => {
          if (!code) throw new IdentityProviderError(ProviderProblem.AnswerRefused)
          return provider.complete(client, { code, state, iss }, secrets)
        }
        const earlier = cookies[SESSION_COOKIE]
        try {
          return await ("version" in basis ? enter(basis.version, returnTo, prove, earlier) : enterWith(basis.changeId, basis.revision, returnTo, prove, earlier))
        } catch (error) {
          return failed(returnTo, error)
        }
      },

      async signOut({ cookies }) {
        const token = cookies[SESSION_COOKIE]
        if (token) await sessions.end(token)
        return { cookies: [sessionCookie("", 0)] }
      },
    },
  }
}
