import type { AUTH_EXCHANGES } from "./auth"
import type { Examples, ExchangeExamples, NamedExamples } from "./examples"
import type { ConnectionTest, SIGN_IN_OPERATIONS, SignInSettings } from "./sign-in-settings"

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const CALLBACK = "https://beliefloop.example.com/api/auth/google/callback"
const CLIENT = "123456789012-present.apps.googleusercontent.com"
const NEXT_CLIENT = "123456789012-next.apps.googleusercontent.com"
const replaced = { action: "replace" as const, value: "invented-client-secret" }

const present: SignInSettings = {
  version: 1,
  origin: "environment",
  updatedAt: at(0),
  updatedBy: null,
  clientId: CLIENT,
  allowedDomain: "example.com",
  clientSecret: { isSet: true, isReadable: true },
  callbackUrl: CALLBACK,
  canBeChanged: true,
  prepared: null,
}
const prepared: SignInSettings = {
  ...present,
  prepared: { clientId: NEXT_CLIENT, allowedDomain: "example.com", baseVersion: 1, preparedAt: at(40), preparedBy: "alex", expiresAt: "2026-12-21T09:40:00.000Z" },
}
const accepted: ConnectionTest = { outcome: "accepted", proven: ["provider_reachable", "client_accepted"], unproven: ["redirect_uri", "consent_screen", "allowed_domain"], testedAt: at(41) }
const refused: ConnectionTest = { outcome: "refused", proven: ["provider_reachable"], unproven: ["client_accepted", "redirect_uri", "consent_screen", "allowed_domain"], testedAt: at(41) }

// The Admin Alex prepares another client for the same domain.
export const SIGN_IN_EXAMPLES: Pick<Examples, keyof typeof SIGN_IN_OPERATIONS> = {
  getSignInSettings: { response: present },
  prepareSignInSettings: { body: { expectedVersion: 1, clientId: NEXT_CLIENT, clientSecret: replaced, allowedDomain: "example.com" }, response: prepared },
  testSignInSettings: { body: { subject: "active" }, response: accepted },
  discardSignInSettings: { body: {}, response: present },
}
export const SIGN_IN_NAMED: Pick<NamedExamples, keyof typeof SIGN_IN_OPERATIONS> = {
  getSignInSettings: { responses: { prepared: { summary: "Another client waits to be activated", value: prepared } } },
  testSignInSettings: { responses: { refused: { summary: "Google does not accept the client secret", value: refused } }, failures: { conflict: { nothingPrepared: "Nothing is prepared" } } },
}

// The first setup of the same installation, had it started without an environment.
const progress = { purpose: "bootstrap" as const, expiresAt: "2026-12-20T10:25:00.000Z", signIn: null }
const signIn = { clientId: CLIENT, allowedDomain: "example.com", adminEmail: "alex@example.com" }
export const AUTH_EXAMPLES: Pick<ExchangeExamples, keyof typeof AUTH_EXCHANGES> = {
  getSetupStatus: { response: { authentication: "google", initialized: false, codeRedeemed: false, callbackUrl: CALLBACK, problems: [] } },
  redeemSetupCode: { body: { code: "invented-setup-code" }, response: progress },
  getSetupSignIn: { response: { ...progress, signIn } },
  saveSetupSignIn: { body: { ...signIn, clientSecret: replaced }, response: { ...progress, signIn } },
  testSetupSignIn: { body: {}, response: accepted },
}
