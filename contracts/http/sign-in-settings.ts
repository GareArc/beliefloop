import { z } from "zod"
import { EmailDomain, Id, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation } from "./operation"
import { changeOf, SecretReplacement, SecretState, settingsMeta } from "./settings"

// How people sign in, for an Admin. The first setup and the recovery are exchanges in `auth.ts`. See #94.
//
// Another client or domain is prepared, tested and then activated by a sign-in of the Admin who prepared it. Until then the
// present one stays in use, so a wrong value locks nobody out.

export const GoogleClientId = z.string().trim().min(1).max(500).regex(/^\S+$/, "must not contain whitespace").describe("The client ID from the Google Cloud console")

// - accepted: Google knows the client and its secret.
// - refused: Google does not accept the client ID or the client secret.
// - unavailable: Google did not answer. This says nothing about the client.
// - inconclusive: Google answered something that says neither.
export const ConnectionOutcome = { Accepted: "accepted", Refused: "refused", Unavailable: "unavailable", Inconclusive: "inconclusive" } as const
export type ConnectionOutcome = ValueOf<typeof ConnectionOutcome>

export const ConnectionFact = {
  // The server reaches Google and reads its configuration.
  ProviderReachable: "provider_reachable",
  // The client ID and the client secret belong together and are in use.
  ClientAccepted: "client_accepted",
  // The callback address is registered at the client.
  RedirectUri: "redirect_uri",
  // Google shows its consent screen to people of the domain and lets them pass.
  ConsentScreen: "consent_screen",
  // The domain is the one of the Google Workspace, and an account of it can sign in.
  AllowedDomain: "allowed_domain",
} as const
export type ConnectionFact = ValueOf<typeof ConnectionFact>

export const ConnectionTest = z.strictObject({
  outcome: z.enum(ConnectionOutcome),
  proven: z.array(z.enum(ConnectionFact)).describe("What this test showed"),
  unproven: z.array(z.enum(ConnectionFact)).describe("What it did not show. The redirect URI, the consent screen and the domain show only in a real sign-in"),
  testedAt: Timestamp,
})
export type ConnectionTest = z.infer<typeof ConnectionTest>

export const PreparedSignIn = z.strictObject({
  clientId: GoogleClientId,
  allowedDomain: EmailDomain,
  baseVersion: z.int().positive().describe("The version that it replaces. If the settings have another one by now, prepare it again"),
  preparedAt: Timestamp,
  preparedBy: Id.describe("Only this Admin can activate it"),
  expiresAt: Timestamp,
})
export type PreparedSignIn = z.infer<typeof PreparedSignIn>

export const SignInSettings = z.strictObject({
  ...settingsMeta,
  clientId: GoogleClientId,
  allowedDomain: EmailDomain,
  clientSecret: SecretState,
  callbackUrl: z.url().describe("Has to be registered as a redirect URI of the client at Google"),
  canBeChanged: z.boolean().describe("False if the server has no key to store a secret with: an operator sets SETTINGS_ENCRYPTION_KEY and starts it again"),
  prepared: PreparedSignIn.nullable().describe("What waits to be activated, and is not in use"),
})
export type SignInSettings = z.infer<typeof SignInSettings>

const path = "/api/settings/sign-in"
const { Conflict, Unsupported } = ApiErrorCode

export const SIGN_IN_OPERATIONS = {
  getSignInSettings: operation({
    method: HttpMethod.Get,
    path,
    summary: "The client at Google and the domain that people sign in with, and what is prepared to replace them",
    access: Access.Admin,
    response: SignInSettings,
    errors: [Unsupported],
  }),
  prepareSignInSettings: operation({
    method: HttpMethod.Put,
    path: `${path}/prepared`,
    summary: "Prepares another client or domain. The present one stays in use until `activateSignInSettings` ends well. Replaces what was prepared before",
    access: Access.Admin,
    body: changeOf({
      clientId: GoogleClientId,
      clientSecret: SecretReplacement.optional().describe("Leave it out to keep the one that this server has for the same client. Another client needs its own"),
      allowedDomain: EmailDomain.describe("With another domain, the sessions of everybody outside of it end when it is activated. Their accounts stay"),
    }),
    response: SignInSettings,
    errors: [Conflict, Unsupported],
  }),
  testSignInSettings: operation({
    method: HttpMethod.Post,
    path: `${path}/test`,
    summary: "Asks Google whether it accepts a client. Changes nothing",
    access: Access.Admin,
    body: z.strictObject({ subject: z.enum(["active", "prepared"]) }),
    response: ConnectionTest,
    errors: [Conflict, Unsupported],
  }),
  discardSignInSettings: operation({
    method: HttpMethod.Post,
    path: `${path}/prepared/discard`,
    summary: "Drops what is prepared. Does nothing if there is nothing",
    access: Access.Admin,
    body: z.strictObject({}),
    response: SignInSettings,
    errors: [Unsupported],
  }),
}
