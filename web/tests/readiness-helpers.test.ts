import { PrerequisiteId, ReadinessBlocker } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { describe, expect, test } from "vitest"
import { isActionableForCaller, PREREQUISITE_META, READINESS_BLOCKER_LABELS, readinessSummaryCounts } from "@/features/onboarding/readiness-helpers"

describe("web readiness helpers", () => {
  test("every PrerequisiteId and ReadinessBlocker has a human-readable label", () => {
    for (const id of Object.values(PrerequisiteId)) {
      expect(PREREQUISITE_META[id].title.length).toBeGreaterThan(0)
      expect(PREREQUISITE_META[id].description.length).toBeGreaterThan(0)
    }
    for (const blocker of ReadinessBlocker) {
      expect(READINESS_BLOCKER_LABELS[blocker].length).toBeGreaterThan(0)
    }
  })

  test("gates clickable actions strictly on action.canAct and non-null operation", () => {
    expect(isActionableForCaller(null)).toBe(false)
    expect(isActionableForCaller({ code: "store_model_key", by: "admin", operation: "setModelCredential", canAct: true })).toBe(true)
    expect(isActionableForCaller({ code: "store_model_key", by: "admin", operation: "setModelCredential", canAct: false })).toBe(false)
    expect(isActionableForCaller({ code: "recover_sign_in", by: "operator", operation: null, canAct: true })).toBe(false)
  })

  test("counts required vs optional prerequisites accurately", () => {
    const counts = readinessSummaryCounts(EXAMPLES.getReadiness.response)
    expect(counts.requiredTotal + counts.optionalTotal).toBe(EXAMPLES.getReadiness.response.prerequisites.length)
    expect(counts.requiredDone).toBeLessThanOrEqual(counts.requiredTotal)
    expect(counts.optionalDone).toBeLessThanOrEqual(counts.optionalTotal)
  })
})
