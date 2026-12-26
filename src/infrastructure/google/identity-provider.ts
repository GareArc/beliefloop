import * as oidc from "openid-client"
import { z } from "zod"
import { type IdentityProvider, IdentityProviderError, ProviderProblem } from "../../application/sign-in"
import { isExactText } from "../../../contracts"

const GOOGLE_ISSUER = "https://accounts.google.com"
const SCOPE = "openid email profile"
const CALL_LIMIT_MS = 10_000

export type GoogleOptions = {
  clientId: string
  clientSecret: string
  // The exact address that is registered with Google.
  redirectUri: string
  // Tells Google which accounts to offer. It proves nothing: only the claims of the ID token do.
  allowedDomain: string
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
    throw new IdentityProviderError(problemOf(error))
  }
}

// OpenID Connect with Google: the authorization code flow with PKCE, state and nonce.
export function createGoogleIdentityProvider(options: GoogleOptions): IdentityProvider {
  const { clientId, clientSecret, redirectUri, allowedDomain, issuer = { url: GOOGLE_ISSUER, allowHttp: false }, callLimitMs = CALL_LIMIT_MS } = options
  let discovered: Promise<oidc.Configuration> | null = null

  // On the first sign-in and not at the start, so that the server starts without a network. A failure is forgotten, and
  // the next sign-in asks again.
  function configuration(): Promise<oidc.Configuration> {
    discovered ??= oidc
      .discovery(new URL(issuer.url), clientId, { id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost(clientSecret), {
        timeout: callLimitMs / 1000,
        // Without the first one the library trusts the connection to the token endpoint and never looks at the signature.
        execute: [oidc.enableNonRepudiationChecks, ...(issuer.allowHttp ? [oidc.allowInsecureRequests] : [])],
      })
      .catch(error => {
        discovered = null
        throw error
      })
    return discovered
  }

  return {
    begin: () =>
      guarded(async () => {
        const config = await configuration()
        const secrets = { state: oidc.randomState(), nonce: oidc.randomNonce(), codeVerifier: oidc.randomPKCECodeVerifier() }
        const location = oidc.buildAuthorizationUrl(config, {
          redirect_uri: redirectUri,
          scope: SCOPE,
          state: secrets.state,
          nonce: secrets.nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(secrets.codeVerifier),
          code_challenge_method: "S256",
          hd: allowedDomain,
          // Otherwise Google silently takes the one account it knows, and nobody could correct a refused one.
          prompt: "select_account",
        })
        return { location: location.href, secrets }
      }),

    complete: ({ code, state, iss }, secrets) =>
      guarded(async () => {
        const answer = new URL(redirectUri)
        answer.search = new URLSearchParams({ code, state, ...(iss !== undefined && { iss }) }).toString()
        const tokens = await oidc.authorizationCodeGrant(await configuration(), answer, {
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
  }
}
