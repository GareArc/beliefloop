import type { Examples } from "./examples"
import type { RUNTIME_OPERATIONS } from "./runtime"

export const RUNTIME_EXAMPLES: Pick<Examples, keyof typeof RUNTIME_OPERATIONS> = {}
