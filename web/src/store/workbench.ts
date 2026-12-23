import { create } from "zustand"

export type TensionViewMode = "change_vs_context" | "observed_vs_asserted"

type WorkbenchState = {
  tensionViewMode: TensionViewMode
  selectedAlertIds: string[]
  setTensionViewMode: (mode: TensionViewMode) => void
  toggleAlertSelection: (alertId: string) => void
  clearAlertSelection: () => void
}

export const useWorkbenchStore = create<WorkbenchState>(set => ({
  tensionViewMode: "change_vs_context",
  selectedAlertIds: [],
  setTensionViewMode: tensionViewMode => set({ tensionViewMode }),
  toggleAlertSelection: alertId =>
    set(({ selectedAlertIds }) => ({
      selectedAlertIds: selectedAlertIds.includes(alertId)
        ? selectedAlertIds.filter(id => id !== alertId)
        : [...selectedAlertIds, alertId],
    })),
  clearAlertSelection: () => set({ selectedAlertIds: [] }),
}))
