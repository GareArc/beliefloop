import { z } from "zod"
import type { ValueOf } from "../primitives"
import { exchange, HttpMethod } from "./operation"

// Sign-in with Google and sign-out. Owner: the identity service.

// Why a sign-in ended without a session. It stands as `signInError` in the address that the browser returns to.
export const SignInError = {
  // The person declined, or Google ended the sign-in.
  Cancelled: "cancelled",
  // The answer belongs to no sign-in of this browser, or it came too late. Starting again helps.
  Expired: "expired",
  // Not an account of the allowed Google Workspace.
  DomainNotAllowed: "domain_not_allowed",
  EmailNotVerified: "email_not_verified",
  // An Admin disabled the account.
  AccountDisabled: "account_disabled",
  // Google could not be asked, or its answer was refused.
  Failed: "failed",
} as const
export type SignInError = ValueOf<typeof SignInError>
export const SIGN_IN_ERROR_PARAM = "signInError"

// A path of this server, so that a link cannot lead a member elsewhere after the sign-in. Percent-encoded, as
// `location.pathname + location.search` gives it, so that it fits into the cookie of the attempt.
const ReturnTo = z
  .string()
  .max(2_000)
  .regex(/^\/(?![/\\])[!-[\]-~]*$/, "must be a percent-encoded path of this server")

export const AUTH_EXCHANGES = {
  signIn: exchange({
    method: HttpMethod.Get,
    path: "/api/auth/google/login",
    summary: "Starts the sign-in. Navigate the browser here",
    status: 302,
    outcome: "To Google. The answer sets a cookie for this attempt that lasts a few minutes",
    query: { returnTo: ReturnTo.default("/") },
  }),
  completeSignIn: exchange({
    method: HttpMethod.Get,
    path: "/api/auth/google/callback",
    summary: "Google sends the browser here. Register this exact address in the Google Cloud console, and never call it",
    status: 302,
    outcome: `To \`returnTo\`. The answer sets the session cookie, or \`${SIGN_IN_ERROR_PARAM}\` in the address says why not: ${Object.values(SignInError).join(", ")}`,
    // Google adds others, which are ignored.
    query: { code: z.string().optional(), state: z.string().optional(), error: z.string().optional(), iss: z.string().optional() },
  }),
  signOut: exchange({
    method: HttpMethod.Post,
    path: "/api/auth/logout",
    summary: "Ends the session on the server and removes its cookie. Does nothing without one",
    status: 204,
    outcome: "Nobody is signed in",
    body: z.strictObject({}),
  }),
}
