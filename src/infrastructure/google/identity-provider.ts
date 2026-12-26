import * as oidc from "openid-client"
import { z } from "zod"
import { type IdentityProvider, IdentityProviderError, ProviderProblem } from "../../application/identity-provider"
import type { GoogleClient } from "../../modules/sign-in"
import { isExactText } from "../../../contracts"

const GOOGLE_ISSUER = "https://accounts.google.com"
const SCOPE = "openid email profile"
const CALL_LIMIT_MS = 10_000

export type GoogleOptions = {
  // The exact address that is registered with Google.
  redirectUri: string
  // Another issuer, for a test. Only `allowHttp` lets it do without HTTPS.
  issuer?: { url: string; allowHttp: boolean }
  // For each request to Google.
  callLimitMs?: number
}

// The claims that the library does not know. The name and the picture are only shown, so an unusable one is left out.
const Claims = z.object({
  iss: z.string().min(1),
  sub: z.string().min(1).max(255).refine(isExactText),
  email: z.email(),
  email_verified: z.boolean().catch(false),
  hd: z.string().nullable().catch(null).default(null),
  name: z.string().trim().min(1).refine(isExactText).nullable().catch(null).default(null),
  picture: z.url({ protocol: /^https$/ }).refine(isExactText).nullable().catch(null).default(null),
})

const REFUSED_CLIENT = ["invalid_client", "unauthorized_client"]
// The library names every answer that broke a rule. These, and an error without a code, mean that no usable one arrived.
// An answer that stops in the middle counts as one that cannot be parsed.
const UNAVAILABLE_CODES = ["OAUTH_TIMEOUT", "OAUTH_ABORT", "OAUTH_RESPONSE_IS_NOT_CONFORM", "OAUTH_RESPONSE_IS_NOT_JSON", "OAUTH_PARSE_ERROR"]

// The error itself is dropped, because its cause can hold a token.
function problemOf(error: unknown): ProviderProblem {
  if (error instanceof oidc.WWWAuthenticateChallengeError) return ProviderProblem.ClientRefused
  if (error instanceof oidc.ResponseBodyError) return REFUSED_CLIENT.includes(error.error) ? ProviderProblem.ClientRefused : ProviderProblem.AnswerRefused
  if (error instanceof z.ZodError) return ProviderProblem.AnswerRefused
  const code = error instanceof oidc.ClientError ? error.code : undefined
  return code === undefined || UNAVAILABLE_CODES.includes(code) ? ProviderProblem.Unavailable : ProviderProblem.AnswerRefused
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof IdentityProviderError ? error : new IdentityProviderError(problemOf(error))
  }
}

// OpenID Connect with Google: the authorization code flow with PKCE, state and nonce.
export function createGoogleIdentityProvider(options: GoogleOptions): IdentityProvider {
  const { redirectUri, issuer = { url: GOOGLE_ISSUER, allowHttp: false }, callLimitMs = CALL_LIMIT_MS } = options
  // What Google published about itself, with its keys, for the client that was used last.
  let known: { client: GoogleClient; configuration: Promise<oidc.Configuration> } | null = null

  const discover = ({ clientId, clientSecret }: GoogleClient) =>
    oidc.discovery(new URL(issuer.url), clientId, { id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost(clientSecret), {
      timeout: callLimitMs / 1000,
      // Without the first one the library trusts the connection to the token endpoint and never looks at the signature.
      execute: [oidc.enableNonRepudiationChecks, ...(issuer.allowHttp ? [oidc.allowInsecureRequests] : [])],
    })

  // On the first sign-in and not at the start, so that the server starts without a network. A failure is forgotten, and
  // the next sign-in asks again.
  function configurationOf(client: GoogleClient): Promise<oidc.Configuration> {
    if (known?.client.clientId === client.clientId && known.client.clientSecret === client.clientSecret) return known.configuration
    const entry = { client, configuration: discover(client) }
    known = entry
    entry.configuration.catch(() => {
      if (known === entry) known = null
    })
    return entry.configuration
  }

  return {
    begin: client =>
      guarded(async () => {
        const config = await configurationOf(client)
        const secrets = { state: oidc.randomState(), nonce: oidc.randomNonce(), codeVerifier: oidc.randomPKCECodeVerifier() }
        const location = oidc.buildAuthorizationUrl(config, {
          redirect_uri: redirectUri,
          scope: SCOPE,
          state: secrets.state,
          nonce: secrets.nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(secrets.codeVerifier),
          code_challenge_method: "S256",
          // Which accounts to offer. It proves nothing: only the claims of the ID token do.
          hd: client.allowedDomain,
          // Otherwise Google silently takes the one account it knows, and nobody could correct a refused one.
          prompt: "select_account",
        })
        return { location: location.href, secrets }
      }),

    complete: (client, { code, state, iss }, secrets) =>
      guarded(async () => {
        const answer = new URL(redirectUri)
        answer.search = new URLSearchParams({ code, state, ...(iss !== undefined && { iss }) }).toString()
        const tokens = await oidc.authorizationCodeGrant(await configurationOf(client), answer, {
          expectedState: secrets.state,
          expectedNonce: secrets.nonce,
          pkceCodeVerifier: secrets.codeVerifier,
          idTokenExpected: true,
        })
        const claims = Claims.parse(tokens.claims())
        return {
          issuer: claims.iss,
          subject: claims.sub,
          email: claims.email,
          emailVerified: claims.email_verified,
          hostedDomain: claims.hd,
          name: claims.name,
          avatarUrl: claims.picture,
        }
      }),

    // Google checks the client before the code. So it refuses a wrong client, and of a right one only the invented code.
    check: client =>
      guarded(async () => {
        // Asked again each time, because a test should not tell what was true earlier.
        const config = await discover(client)
        try {
          await oidc.genericGrantRequest(config, "authorization_code", { code: "connection-test", redirect_uri: redirectUri, code_verifier: oidc.randomPKCECodeVerifier() })
        } catch (error) {
          if (error instanceof oidc.ResponseBodyError && error.error === "invalid_grant") return
          throw error
        }
        // No server gives a token for an invented code.
        throw new IdentityProviderError(ProviderProblem.AnswerRefused)
      }),
  }
}
