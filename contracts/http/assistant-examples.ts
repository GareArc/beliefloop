import type { Examples } from "./examples"
import type { ASSISTANT_OPERATIONS } from "./assistant"

export const ASSISTANT_EXAMPLES: Pick<Examples, keyof typeof ASSISTANT_OPERATIONS> = {}
