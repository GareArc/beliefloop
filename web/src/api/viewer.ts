import { create } from "zustand"
import { persist } from "zustand/middleware"

// Which preset member uses this browser. It is no login: the server takes the first member while nobody was chosen.
// A tab that is already open keeps its own member, so two tabs can show two viewers.
type ViewerState = { memberId: string | null; select(memberId: string | null): void }

export const useViewerStore = create<ViewerState>()(
  persist(set => ({ memberId: null, select: memberId => set({ memberId }) }), {
    name: "beliefloop.member",
    partialize: ({ memberId }) => ({ memberId }),
  }),
)

export const currentMemberId = (): string | null => useViewerStore.getState().memberId
