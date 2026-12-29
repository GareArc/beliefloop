import { ActionBy, NextActionCode } from "@beliefloop/contracts/http"
import { describe, expect, test } from "vitest"
import { ACTION_BY_LABELS, NEXT_ACTION_LABELS, routeForOperation, STATUS_REASON_LABELS } from "@/features/shell/status-translations"

describe("status translations and operation routing", () => {
  test("provides non-empty human-readable labels for every contract status code", () => {
    expect(Object.keys(STATUS_REASON_LABELS).length).toBeGreaterThan(0)
    for (const label of Object.values(STATUS_REASON_LABELS)) {
      expect(label.trim().length).toBeGreaterThan(0)
    }
    for (const action of Object.values(NextActionCode)) {
      expect(NEXT_ACTION_LABELS[action]?.trim().length).toBeGreaterThan(0)
    }
    for (const actor of Object.values(ActionBy)) {
      expect(ACTION_BY_LABELS[actor]?.trim().length).toBeGreaterThan(0)
    }
  })

  test("maps remediation operations to their owning workspace routes", () => {
    expect(routeForOperation(null)).toBeNull()
    expect(routeForOperation("unknownOperation")).toBeNull()

    expect(routeForOperation("setModelCredential")).toEqual({ to: "/settings/$section", params: { section: "models" } })
    expect(routeForOperation("updateModelSettings")).toEqual({ to: "/settings/$section", params: { section: "models" } })
    expect(routeForOperation("updateGitHubSettings")).toEqual({ to: "/settings/$section", params: { section: "github" } })
    expect(routeForOperation("updateRuntimeSettings")).toEqual({ to: "/settings/$section", params: { section: "runtime" } })
    expect(routeForOperation("resumePaidCalls")).toEqual({ to: "/settings/$section", params: { section: "runtime" } })

    for (const op of [
      "addDocument",
      "setDocument",
      "retryDocumentVersion",
      "addRepository",
      "setRepository",
      "checkRepository",
      "backfillRepository",
      "retryPullRequest",
    ]) {
      expect(routeForOperation(op)).toEqual({ to: "/sources" })
    }

    expect(routeForOperation("retryResolution")).toEqual({ to: "/findings" })
  })
})
