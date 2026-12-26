import { CAPABILITY_OPERATIONS, capabilitiesOf } from "./capabilities"
import type { Examples } from "./examples"
import { STATUS_EXAMPLES } from "./status-examples"

// An Admin at the moment that the example of the status shows.
export const CAPABILITY_EXAMPLES: Pick<Examples, keyof typeof CAPABILITY_OPERATIONS> = {
  getCapabilities: { response: capabilitiesOf(STATUS_EXAMPLES.getStatus.response, { role: "admin" }) },
}
