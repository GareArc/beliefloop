import type { Examples } from "./examples"
import type { DISCOVERY_OPERATIONS } from "./discovery"

export const DISCOVERY_EXAMPLES: Pick<Examples, keyof typeof DISCOVERY_OPERATIONS> = {}
