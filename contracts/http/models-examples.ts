import type { Examples } from "./examples"
import type { MODEL_OPERATIONS } from "./models"

export const MODEL_EXAMPLES: Pick<Examples, keyof typeof MODEL_OPERATIONS> = {}
