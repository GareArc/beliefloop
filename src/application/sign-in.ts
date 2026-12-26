import { z } from "zod"
import { OperationError } from "../../contracts"
import { AUTH_EXCHANGES, Authentication, type CookieChange, type ExchangeResult, SESSION_COOKIE, SIGN_IN_ERROR_PARAM, SignInError } from "../../contracts/http"
import { domainOf, type Members } from "../modules/members"
import type { Sessions } from "../modules/sessions"
import type { Clock } from "../shared/clock"
import type { Log } from "../shared/log"
import { type IdentityService, unauthenticated } from "./identity"

// What ties the answer of the provider to the browser that asked. Only this browser and this server ever hold it.
const AttemptSecrets = z.strictObject({ state: z.string().min(1), nonce: z.string().min(1), codeVerifier: z.string().min(1) })
export type AttemptSecrets = z.infer<typeof AttemptSecrets>
const Attempt = AttemptSecrets.extend({ returnTo: z.string(), startedAt: z.number() })

// What a signed ID token says, after its signature, issuer, audience, time and nonce were checked. Who may enter is
// decided here and not by the provider.
export type ProvenClaims = {
  issuer: string
  subject: string
  email: string
  emailVerified: boolean
  // The Google Workspace that the account belongs to. Null for a private account.
  hostedDomain: string | null
  name: string | null
  avatarUrl: string | null
}

export const ProviderProblem = {
  // It did not answer, or not in time.
  Unavailable: "provider_unavailable",
  // It does not accept the client ID or the client secret.
  ClientRefused: "client_refused",
  // Its answer, or the code that the browser brought, did not pass a check.
  AnswerRefused: "answer_refused",
} as const
export type ProviderProblem = (typeof ProviderProblem)[keyof typeof ProviderProblem]

export class IdentityProviderError extends Error {
  override name = "IdentityProviderError"

  constructor(readonly problem: ProviderProblem) {
    super("The identity provider did not prove who this is")
  }
}

// Both reject with an `IdentityProviderError`, which holds nothing that the provider said.
export interface IdentityProvider {
  begin(): Promise<{ location: string; secrets: AttemptSecrets }>
  complete(answer: { code: string; state: string; iss?: string }, secrets: AttemptSecrets): Promise<ProvenClaims>
}

export interface Seal {
  close(text: string): string
  // Null unless this key closed exactly this.
  open(sealed: string): string | null
}

export type SignInPorts = {
  provider: IdentityProvider
  members: Pick<Members, "signIn" | "find" | "isEligible">
  sessions: Sessions
  seal: Seal
  clock: Clock
  log: Log
  // In lower case.
  allowedDomain: string
  publicOrigin: string
}

export const ATTEMPT_COOKIE = "beliefloop_sign_in"
export const ATTEMPT_LIFETIME_MS = 10 * 60_000
const ATTEMPT_PATH = "/api/auth/google"
export const CALLBACK_PATH = AUTH_EXCHANGES.completeSignIn.path

function refusalOf({ hostedDomain, email, emailVerified }: ProvenClaims, allowedDomain: string): SignInError | null {
  if (hostedDomain?.toLowerCase() !== allowedDomain || domainOf(email) !== allowedDomain) return SignInError.DomainNotAllowed
  return emailVerified ? null : SignInError.EmailNotVerified
}

// Google accounts of one Workspace domain, with server-side sessions. A person who never finishes a sign-in leaves
// nothing on the server: the attempt lives in a sealed cookie of a few minutes.
export function createSignIn({ provider, members, sessions, seal, clock, log, allowedDomain, publicOrigin }: SignInPorts): IdentityService {
  const attemptCookie = (value: string, maxAgeSeconds: number): CookieChange => ({ name: ATTEMPT_COOKIE, value, maxAgeSeconds, path: ATTEMPT_PATH })
  const sessionCookie = (value: string, maxAgeSeconds: number): CookieChange => ({ name: SESSION_COOKIE, value, maxAgeSeconds })

  // An absolute address of this server, whatever `returnTo` holds. An outcome of an earlier sign-in is taken out of it.
  function addressOf(returnTo: string, error?: SignInError): string {
    const url = new URL(publicOrigin + returnTo)
    if (url.searchParams.has(SIGN_IN_ERROR_PARAM)) url.searchParams.delete(SIGN_IN_ERROR_PARAM)
    if (error) url.search += `${url.search ? "&" : "?"}${SIGN_IN_ERROR_PARAM}=${error}`
    return url.href
  }

  function refused(returnTo: string, code: SignInError): ExchangeResult {
    log("sign_in_refused", { code })
    return { location: addressOf(returnTo, code), cookies: [attemptCookie("", 0)] }
  }

  // The browser is on its way, so it gets back to the application whatever happens.
  function failed(returnTo: string, error: unknown): ExchangeResult {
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

  return {
    authentication: Authentication.Google,
    publicOrigin,
    problems: [],

    // Reads the session and the account each time, so that a disabled account or another role acts at once.
    async authenticate({ cookies }) {
      const token = cookies[SESSION_COOKIE]
      const session = token ? await sessions.find(token) : null
      const account = session && (await members.find(session.memberId))
      if (!account || !members.isEligible(account)) {
        // Another process with an earlier setting can have started it after this one opened.
        if (session) await sessions.end(token!)
        throw unauthenticated()
      }
      return { memberId: account.id, role: account.role, expiresAt: session!.expiresAt }
    },

    exchanges: {
      async signIn({ query: { returnTo } }) {
        try {
          const { location, secrets } = await provider.begin()
          const attempt: z.infer<typeof Attempt> = { ...secrets, returnTo, startedAt: clock.now().getTime() }
          return { location, cookies: [attemptCookie(seal.close(JSON.stringify(attempt)), ATTEMPT_LIFETIME_MS / 1000)] }
        } catch (error) {
          return failed(returnTo, error)
        }
      },

      async completeSignIn({ query: { code, state, error, iss }, cookies }) {
        const attempt = openAttempt(cookies[ATTEMPT_COOKIE])
        if (!attempt || state !== attempt.state) return refused("/", SignInError.Expired)
        const { returnTo, startedAt: _, ...secrets } = attempt
        if (error !== undefined) return refused(returnTo, SignInError.Cancelled)
        try {
          if (!code) throw new IdentityProviderError(ProviderProblem.AnswerRefused)
          const claims = await provider.complete({ code, state, iss }, secrets)
          const refusal = refusalOf(claims, allowedDomain)
          if (refusal) return refused(returnTo, refusal)
          const { issuer, subject, name, avatarUrl } = claims
          const email = claims.email.toLowerCase()
          const account = await members.signIn({ issuer, subject, email, name: name ?? email, avatarUrl })
          // The second check is the one that holds if an Admin disables the account at this moment.
          const session = account.isActive ? await sessions.start(account.id) : null
          if (!session) return refused(returnTo, SignInError.AccountDisabled)
          const earlier = cookies[SESSION_COOKIE]
          if (earlier) await sessions.end(earlier)
          log("sign_in_completed", { memberId: account.id })
          const seconds = Math.floor((Date.parse(session.expiresAt) - clock.now().getTime()) / 1000)
          return { location: addressOf(returnTo), cookies: [sessionCookie(session.token, seconds), attemptCookie("", 0)] }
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
