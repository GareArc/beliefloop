import type { Examples } from "./examples"
import type { ANALYTICS_OPERATIONS } from "./analytics"

export const ANALYTICS_EXAMPLES: Pick<Examples, keyof typeof ANALYTICS_OPERATIONS> = {}
