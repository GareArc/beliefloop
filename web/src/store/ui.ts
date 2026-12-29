import type { BeliefRef, SourceRef } from "@beliefloop/contracts"
import { create } from "zustand"
import { persist } from "zustand/middleware"
import type { Locale } from "@/i18n/catalog"

export type ThemeMode = "light" | "dark"

export type InspectEntry =
  | { type: "belief"; ref: BeliefRef }
  | { type: "source"; ref: SourceRef }
  | { type: "analysis"; operationId: string; ticketId?: string }

export type ActiveModal = "search" | "topics" | "help" | "profile" | null

export type ToastAction = {
  label: string
  onClick: () => void
}

export type ToastTone = "success" | "error"

export type ToastItem = {
  id: number
  message: string
  tone?: ToastTone
  action?: ToastAction
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === "string" && error.trim()) return error
  return fallback
}

type UiState = {
  theme: ThemeMode
  locale: Locale | null
  timeZone: string | null
  sidebarCollapsed: boolean
  mobileNavOpen: boolean
  setupBannerDismissed: boolean
  inspectStack: InspectEntry[]
  activeModal: ActiveModal
  toast: ToastItem | null
  setTheme: (theme: ThemeMode) => void
  toggleTheme: () => void
  setLocale: (locale: Locale | null) => void
  setTimeZone: (timeZone: string | null) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  toggleSidebarCollapsed: () => void
  setMobileNavOpen: (open: boolean) => void
  setSetupBannerDismissed: (dismissed: boolean) => void
  pushInspect: (entry: InspectEntry) => void
  replaceInspect: (entry: InspectEntry) => void
  popInspect: () => void
  clearInspect: () => void
  setActiveModal: (modal: ActiveModal) => void
  showToast: (message: string, action?: ToastAction) => void
  showErrorToast: (error: unknown, fallback?: string) => void
  dismissToast: () => void
}

let toastSerial = 0

function applyThemeToDom(theme: ThemeMode): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = theme
  }
}

function applyLocaleToDom(locale: Locale | null): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale ?? "en"
  }
}

// Pure client-side UI preferences and transient overlay state. Never caches domain data.
export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      theme: "light",
      locale: null,
      timeZone: null,
      sidebarCollapsed: false,
      mobileNavOpen: false,
      setupBannerDismissed: false,
      inspectStack: [],
      activeModal: null,
      toast: null,
      setTheme: theme => {
        applyThemeToDom(theme)
        set({ theme })
      },
      toggleTheme: () => {
        const next: ThemeMode = get().theme === "dark" ? "light" : "dark"
        applyThemeToDom(next)
        set({ theme: next })
      },
      setLocale: locale => {
        applyLocaleToDom(locale)
        set({ locale })
      },
      setTimeZone: timeZone => set({ timeZone }),
      setSidebarCollapsed: sidebarCollapsed => set({ sidebarCollapsed }),
      toggleSidebarCollapsed: () => set(state => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setMobileNavOpen: mobileNavOpen => set({ mobileNavOpen }),
      setSetupBannerDismissed: setupBannerDismissed => set({ setupBannerDismissed }),
      pushInspect: entry => set(state => ({ inspectStack: [...state.inspectStack, entry] })),
      replaceInspect: entry => set({ inspectStack: [entry] }),
      popInspect: () => set(state => ({ inspectStack: state.inspectStack.slice(0, -1) })),
      clearInspect: () => set({ inspectStack: [] }),
      setActiveModal: activeModal => set({ activeModal }),
      showToast: (message, action) => set({ toast: { id: ++toastSerial, message, tone: "success", action } }),
      showErrorToast: (error, fallback = "Action failed. Please try again.") =>
        set({ toast: { id: ++toastSerial, message: errorMessageOf(error, fallback), tone: "error" } }),
      dismissToast: () => set({ toast: null }),
    }),
    {
      name: "beliefloop.ui",
      partialize: state => ({
        theme: state.theme,
        locale: state.locale,
        sidebarCollapsed: state.sidebarCollapsed,
      }),
      onRehydrateStorage: () => state => {
        if (state) {
          applyThemeToDom(state.theme)
          applyLocaleToDom(state.locale)
        }
      },
    },
  ),
)
