import type { Timestamp, ValueOf } from "@beliefloop/contracts"
import type { ModelMetadata } from "./providers"

// What asking an endpoint for its list of models brought back, after a look at the key if the provider offers one. It costs nothing and runs no model.
// - listed: the endpoint answered with a list. A provider that shows it to everybody has not looked at the key.
// - refused: it refused the key.
// - no_list: there is no readable list, or the provider offers none and was not asked. It says nothing about the key.
// - moved: it answered with a redirect, which is never followed.
// - no_credit: the provider said that the account or the key has nothing left to spend.
// - rate_limited: it said that too many requests came. It proves nothing.
// - unavailable: nothing answered in time, or the endpoint said that it is broken.
export const CheckOutcome = { Listed: "listed", Refused: "refused", NoList: "no_list", Moved: "moved", NoCredit: "no_credit", RateLimited: "rate_limited", Unavailable: "unavailable" } as const
export type CheckOutcome = ValueOf<typeof CheckOutcome>
export type EndpointCheck = {
  outcome: CheckOutcome
  // Null if nothing answered.
  httpStatus: number | null
  // Whether the provider looked at the key and took it. Null if nobody can tell.
  isKeyValid: boolean | null
  // Null without a list. Only models that read and write text, as far as the list tells.
  models: ModelMetadata[] | null
  // When the list was read.
  at: Timestamp
}

// `apiKey` is null for an endpoint without one.
export type Endpoint = { adapter: string; baseUrl: string; apiKey: string | null }
// Each ends in bounded time and never rejects. The address has to be approved before.
export interface ModelDirectory {
  // Always asks.
  check(endpoint: Endpoint): Promise<EndpointCheck>
  // The list alone. One that was read a short while ago with the same key and address is used again, unless `isFresh`.
  list(endpoint: Endpoint, isFresh?: boolean): Promise<EndpointCheck>
  // Null if there is no list, or the list does not name the model.
  describe(endpoint: Endpoint, model: string): Promise<ModelMetadata | null>
}
