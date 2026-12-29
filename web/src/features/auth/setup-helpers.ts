import { type ConnectionFact, type ConnectionOutcome, SIGN_IN_ERROR_PARAM, SignInError, type SetupStatus } from "@beliefloop/contracts/http"
import type { MessageKey } from "../../i18n/catalog"

const SIGN_IN_ERROR_VALUES = new Set<string>(Object.values(SignInError))

export function parseSignInError(search: string): SignInError | null {
  const raw = new URLSearchParams(search).get(SIGN_IN_ERROR_PARAM)
  if (!raw) return null
  return SIGN_IN_ERROR_VALUES.has(raw) ? (raw as SignInError) : SignInError.Failed
}

export function cleanReturnToPath(href: string): string {
  const url = new URL(href)
  url.searchParams.delete(SIGN_IN_ERROR_PARAM)
  const search = url.searchParams.toString()
  return `${url.pathname}${search ? `?${search}` : ""}`
}

export function signInErrorKeys(code: SignInError): { title: MessageKey; detail: MessageKey } {
  return {
    title: `signIn.error.${code}.title` as MessageKey,
    detail: `signIn.error.${code}.detail` as MessageKey,
  }
}

export function connectionOutcomeKey(outcome: ConnectionOutcome): MessageKey {
  return `connectionTest.outcome.${outcome}` as MessageKey
}

export function connectionFactKey(fact: ConnectionFact): MessageKey {
  return `connectionTest.fact.${fact}` as MessageKey
}

export type SetupStage = "problems" | "redeem" | "configure"

export function deriveSetupStage(status: SetupStatus): SetupStage {
  if (status.problems.length > 0) return "problems"
  return status.codeRedeemed ? "configure" : "redeem"
}

export function isAdminEmailInDomain(adminEmail: string, allowedDomain: string): boolean {
  const email = adminEmail.trim().toLowerCase()
  const domain = allowedDomain.trim().toLowerCase().replace(/^@/, "")
  if (!email || !domain) return false
  const atIndex = email.lastIndexOf("@")
  if (atIndex <= 0) return false
  return email.slice(atIndex + 1) === domain
}
