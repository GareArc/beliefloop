import type { Examples } from "./examples"
import type { EXPLORER_OPERATIONS } from "./explorer"

export const EXPLORER_EXAMPLES: Pick<Examples, keyof typeof EXPLORER_OPERATIONS> = {}
