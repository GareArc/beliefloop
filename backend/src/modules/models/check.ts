import type { ValueOf } from "@beliefloop/contracts"

// What asking an endpoint for its list of models brought back. It costs nothing and runs no model.
// - listed: the endpoint answered with a list. A provider that shows it to everybody has not looked at the key.
// - refused: it refused the key.
// - no_list: something answered that offers no readable list. It says nothing about the key.
// - moved: it answered with a redirect, which is never followed.
// - unavailable: nothing answered in time, or the endpoint said that it is busy or broken.
export const CheckOutcome = { Listed: "listed", Refused: "refused", NoList: "no_list", Moved: "moved", Unavailable: "unavailable" } as const
export type CheckOutcome = ValueOf<typeof CheckOutcome>
export type EndpointCheck = {
  outcome: CheckOutcome
  // Null if nothing answered.
  httpStatus: number | null
  // Whether the list names this model. Null without a list.
  lists(model: string): boolean | null
}

export interface EndpointChecker {
  // Ends in bounded time and never rejects.
  check(endpoint: { baseUrl: string; apiKey: string }): Promise<EndpointCheck>
}
