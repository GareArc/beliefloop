import { z } from "zod"
import { ConnectionFact, ConnectionOutcome, type ConnectionTest } from "../../contracts/http"
import type { GoogleClient, ProvenClaims } from "../modules/sign-in"
import type { Clock } from "../shared/clock"

// What ties the answer of the provider to the browser that asked. Only this browser and this server ever hold it.
export const AttemptSecrets = z.strictObject({ state: z.string().min(1), nonce: z.string().min(1), codeVerifier: z.string().min(1) })
export type AttemptSecrets = z.infer<typeof AttemptSecrets>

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

// All reject with an `IdentityProviderError`, which holds nothing that the provider said. The client comes with every call,
// because another one can be in use by the next sign-in.
export interface IdentityProvider {
  begin(client: GoogleClient): Promise<{ location: string; secrets: AttemptSecrets }>
  complete(client: GoogleClient, answer: { code: string; state: string; iss?: string }, secrets: AttemptSecrets): Promise<ProvenClaims>
  // Resolves if the provider accepts the client ID and the client secret. No person takes part.
  check(client: GoogleClient): Promise<void>
}

const OUTCOMES: Record<ProviderProblem, ConnectionOutcome> = {
  provider_unavailable: ConnectionOutcome.Unavailable,
  client_refused: ConnectionOutcome.Refused,
  answer_refused: ConnectionOutcome.Inconclusive,
}
const PROVEN: Record<ConnectionOutcome, ConnectionFact[]> = {
  accepted: [ConnectionFact.ProviderReachable, ConnectionFact.ClientAccepted],
  refused: [ConnectionFact.ProviderReachable],
  inconclusive: [ConnectionFact.ProviderReachable],
  unavailable: [],
}

export async function testConnection(provider: Pick<IdentityProvider, "check">, client: GoogleClient, clock: Clock): Promise<ConnectionTest> {
  const outcome = await provider.check(client).then(
    () => ConnectionOutcome.Accepted,
    error => {
      if (error instanceof IdentityProviderError) return OUTCOMES[error.problem]
      throw error
    },
  )
  const proven = PROVEN[outcome]
  return { outcome, proven, unproven: Object.values(ConnectionFact).filter(fact => !proven.includes(fact)), testedAt: clock.now().toISOString() }
}
