import { z } from "zod"
import { EmailDomain, Text, Timestamp, type ValueOf } from "../primitives"
import { ApiErrorCode, exchange, HttpMethod } from "./operation"
import { SecretReplacement } from "./settings"
import { ConnectionTest, GoogleClientId } from "./sign-in-settings"
import { Authentication } from "./workspace"

// Sign-in with Google and sign-out, the first setup of an installation, and the last step of another sign-in. Owner: the
// identity service.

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
  // The first setup, a recovery or another sign-in names one account that has to prove itself, and this is another one.
  WrongAccount: "wrong_account",
  // The sign-in settings changed while this was under way. Prepare them again.
  SettingsChanged: "settings_changed",
  // Nobody can sign in before the first setup.
  SetupRequired: "setup_required",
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

const { Unauthenticated, Forbidden, Conflict, Unsupported } = ApiErrorCode
const back = `\`${SIGN_IN_ERROR_PARAM}\` in the address says why not, and then nothing changed`

export const SetupStatus = z.strictObject({
  authentication: z.enum(Authentication).describe("`simulated` in a fixture, a replay or a demonstration, where nothing can be set up"),
  initialized: z.boolean().describe("False until the first Admin has signed in. Then show the setup, and otherwise the sign-in"),
  codeRedeemed: z.boolean().describe("Whether this browser redeemed a code that still admits it to the next steps"),
  callbackUrl: z.url().nullable().describe("Register exactly this address as the redirect URI of the client at Google. Null while the server does not know its own address"),
  problems: z.array(Text).describe("What an operator has to correct on the server first. Names settings and never a value, an account or a domain"),
})
export type SetupStatus = z.infer<typeof SetupStatus>

export const SetupPurpose = { Bootstrap: "bootstrap", Recovery: "recovery" } as const
export type SetupPurpose = ValueOf<typeof SetupPurpose>

export const SetupProgress = z.strictObject({
  purpose: z.enum(SetupPurpose).describe("`recovery` replaces the sign-in of an installation that is set up already"),
  expiresAt: Timestamp.describe("Until then the setup has to be finished. Afterwards an operator creates another code"),
  signIn: z
    .strictObject({ clientId: GoogleClientId, allowedDomain: EmailDomain, adminEmail: z.email() })
    .nullable()
    .describe("What is staged and not in use yet. The client secret is never told"),
})
export type SetupProgress = z.infer<typeof SetupProgress>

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
  getSetupStatus: exchange({
    method: HttpMethod.Get,
    path: "/api/auth/setup",
    summary: "Whether this installation waits for its first setup",
    status: 200,
    outcome: "The state of the installation, for everybody",
    response: SetupStatus,
  }),
  redeemSetupCode: exchange({
    method: HttpMethod.Post,
    path: "/api/auth/setup/code",
    summary: "Redeems the code that an operator created at the command line of the server. It works once",
    status: 200,
    outcome: "This browser may set up the sign-in. The answer sets a cookie for it",
    body: z.strictObject({ code: z.string().trim().min(1).max(200) }),
    response: SetupProgress,
    errors: [Forbidden, Unsupported],
  }),
  getSetupSignIn: exchange({
    method: HttpMethod.Get,
    path: "/api/auth/setup/sign-in",
    summary: "What is staged, for a page that was loaded again",
    status: 200,
    outcome: "The staged sign-in",
    response: SetupProgress,
    admits: "setup",
    errors: [Unauthenticated, Unsupported],
  }),
  saveSetupSignIn: exchange({
    method: HttpMethod.Put,
    path: "/api/auth/setup/sign-in",
    summary: "Stages the client at Google, the domain and the first Admin. Replaces what was staged before",
    status: 200,
    outcome: "It is staged. Nobody can sign in with it before the last step",
    body: z.strictObject({
      clientId: GoogleClientId,
      clientSecret: SecretReplacement.optional().describe("Leave it out to keep the one that this server has for the same client"),
      allowedDomain: EmailDomain.describe("Only accounts of this Google Workspace can sign in"),
      adminEmail: z.email().toLowerCase().describe("Whoever proves this address at Google becomes an Admin. It has to be of the domain"),
    }),
    response: SetupProgress,
    admits: "setup",
    errors: [Unauthenticated, Conflict, Unsupported],
  }),
  testSetupSignIn: exchange({
    method: HttpMethod.Post,
    path: "/api/auth/setup/sign-in/test",
    summary: "Asks Google whether it accepts the staged client. Changes nothing",
    status: 200,
    outcome: "What the test proves, and what only a sign-in proves",
    body: z.strictObject({}),
    response: ConnectionTest,
    admits: "setup",
    errors: [Unauthenticated, Conflict, Unsupported],
  }),
  startSetupSignIn: exchange({
    method: HttpMethod.Get,
    path: "/api/auth/setup/google",
    summary: "The last step of the setup: the first Admin signs in with what is staged. Navigate the browser here",
    status: 302,
    outcome: `To Google, and from there to \`returnTo\`. If the staged address signed in, the settings are in use, the account is an Admin with a session, and the code is spent. Otherwise ${back}`,
    query: { returnTo: ReturnTo.default("/") },
    admits: "setup",
    errors: [Unauthenticated, Conflict, Unsupported],
  }),
  activateSignInSettings: exchange({
    method: HttpMethod.Get,
    path: "/api/auth/google/activation",
    summary: "Puts the prepared sign-in in use: the Admin who prepared it signs in with it. Navigate the browser here",
    status: 302,
    outcome: `To Google, and from there to \`returnTo\`. If the same Google account came back, everybody signs in with the new settings from now on. Otherwise ${back}`,
    query: { returnTo: ReturnTo.default("/") },
    admits: "admin",
    errors: [Unauthenticated, Forbidden, Conflict, Unsupported],
  }),
}
