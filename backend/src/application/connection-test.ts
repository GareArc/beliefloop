import { ConnectionFact, ConnectionOutcome, type ConnectionTest } from "@beliefloop/contracts/http"
import { type GoogleClient, type IdentityProvider, IdentityProviderError, type ProviderProblem } from "../modules/sign-in"
import type { Clock } from "../shared/clock"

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
