import type { Examples } from "./examples"
import type { SETUP_OPERATIONS } from "./setup"

export const SETUP_EXAMPLES: Pick<Examples, keyof typeof SETUP_OPERATIONS> = {
  getSetup: { response: { completedAt: null } },
  completeSetup: { body: {}, response: { completedAt: "2026-12-20T09:00:00.000Z" } },
  getOnboarding: { response: { acknowledgedAt: null } },
  acknowledgeOnboarding: { body: {}, response: { acknowledgedAt: "2026-12-20T09:01:00.000Z" } },
}
