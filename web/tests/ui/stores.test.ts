import { describe, expect, test } from "vitest"
import { currentMemberId, useViewerStore } from "@/api/viewer"
import { useUiStore } from "@/store/ui"

describe("persisted Zustand stores", () => {
  test("useUiStore manages theme, sidebar, inspect stack, toast, and persists only preferences", () => {
    const store = useUiStore.getState()
    expect(store.theme).toBe("light")

    store.toggleTheme()
    expect(useUiStore.getState().theme).toBe("dark")
    expect(document.documentElement.dataset.theme).toBe("dark")
    store.setTheme("light")
    expect(useUiStore.getState().theme).toBe("light")
    expect(document.documentElement.dataset.theme).toBe("light")

    store.setLocale("zh-CN")
    expect(document.documentElement.lang).toBe("zh-CN")

    store.toggleSidebarCollapsed()
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)

    const beliefEntry = { type: "belief" as const, ref: { belief_id: "b-1" } }
    const analysisEntry = { type: "analysis" as const, operationId: "op-1", ticketId: "ticket-1" }
    store.pushInspect(beliefEntry)
    store.pushInspect(analysisEntry)
    expect(useUiStore.getState().inspectStack).toEqual([beliefEntry, analysisEntry])

    store.popInspect()
    expect(useUiStore.getState().inspectStack).toEqual([beliefEntry])

    store.replaceInspect(analysisEntry)
    expect(useUiStore.getState().inspectStack).toEqual([analysisEntry])

    store.clearInspect()
    expect(useUiStore.getState().inspectStack).toEqual([])

    store.showToast("Saved")
    const firstToast = useUiStore.getState().toast
    expect(firstToast).toMatchObject({ message: "Saved", tone: "success" })

    store.showErrorToast(new Error("Network error"))
    const secondToast = useUiStore.getState().toast
    expect(secondToast).toMatchObject({ message: "Network error", tone: "error" })
    expect(secondToast!.id).toBeGreaterThan(firstToast!.id)

    store.showErrorToast("   ", "Fallback message")
    expect(useUiStore.getState().toast?.message).toBe("Fallback message")

    // Only preferences are persisted; transient overlay/toast state must stay out of storage.
    const persisted = JSON.parse(localStorage.getItem("beliefloop.ui") ?? "{}") as { state?: Record<string, unknown> }
    expect(persisted.state).toEqual({
      theme: "light",
      locale: "zh-CN",
      sidebarCollapsed: true,
    })

    store.dismissToast()
    expect(useUiStore.getState().toast).toBeNull()
  })

  test("useViewerStore tracks, persists, and clears the selected simulated member", () => {
    expect(currentMemberId()).toBeNull()
    useViewerStore.getState().select("alex")
    expect(currentMemberId()).toBe("alex")
    expect(JSON.parse(localStorage.getItem("beliefloop.member") ?? "{}")).toMatchObject({
      state: { memberId: "alex" },
    })

    useViewerStore.getState().select(null)
    expect(currentMemberId()).toBeNull()
  })
})
