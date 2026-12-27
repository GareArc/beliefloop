import { Outlet } from "@tanstack/react-router"
import { PanelLeftOpen } from "lucide-react"
import { createContext, useContext, useEffect, useMemo, useState } from "react"
import { ModeBanner } from "@/components/mode-banner"
import { Modal } from "@/components/ui/dialog"
import { ToastViewport } from "@/components/ui/toast"
import { ToolButton, TooltipProvider } from "@/components/ui/tooltip"
import { AuthGate } from "@/features/auth/auth-gate"
import { InspectDrawer } from "@/features/inspect/inspect-drawer"
import { WelcomeModal } from "@/features/onboarding/welcome-modal"
import { CommandSearchModal } from "@/features/search/command-search-modal"
import { HelpDialog } from "@/features/shell/help-dialog"
import { ProfileModal } from "@/features/shell/profile-modal"
import { Sidebar } from "@/features/shell/sidebar"
import { SystemStatusPill } from "@/features/shell/system-status-bar"
import { TopicsModal } from "@/features/topics/topics-modal"
import { useUiStore } from "@/store/ui"

type ShellContextValue = {
  isMobile: boolean
  isNarrow: boolean
  menuButton: React.ReactNode
}

const ShellContext = createContext<ShellContextValue>({
  isMobile: false,
  isNarrow: false,
  menuButton: null,
})

export const useShell = () => useContext(ShellContext)

export function WorkbenchLayout() {
  const sidebarCollapsed = useUiStore(state => state.sidebarCollapsed)
  const toggleSidebarCollapsed = useUiStore(state => state.toggleSidebarCollapsed)
  const mobileNavOpen = useUiStore(state => state.mobileNavOpen)
  const setMobileNavOpen = useUiStore(state => state.setMobileNavOpen)
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)
  const inspectStack = useUiStore(state => state.inspectStack)
  const popInspect = useUiStore(state => state.popInspect)

  const [isMobile, setIsMobile] = useState(() => (typeof window !== "undefined" ? window.matchMedia("(max-width: 1000px)").matches : false))
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== "undefined" ? window.matchMedia("(max-width: 760px)").matches : false))

  useEffect(() => {
    const mobileQuery = window.matchMedia("(max-width: 1000px)")
    const narrowQuery = window.matchMedia("(max-width: 760px)")
    const sync = () => {
      setIsMobile(mobileQuery.matches)
      setIsNarrow(narrowQuery.matches)
      if (!mobileQuery.matches) setMobileNavOpen(false)
    }
    mobileQuery.addEventListener("change", sync)
    narrowQuery.addEventListener("change", sync)
    return () => {
      mobileQuery.removeEventListener("change", sync)
      narrowQuery.removeEventListener("change", sync)
    }
  }, [setMobileNavOpen])

  // Global workbench keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setActiveModal(activeModal === "search" ? null : "search")
        return
      }
      if (event.key === "Escape") {
        if (activeModal) {
          setActiveModal(null)
          return
        }
        if (mobileNavOpen) {
          setMobileNavOpen(false)
          return
        }
        if (inspectStack.length > 0) {
          popInspect()
          return
        }
      }
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable='true']") || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (activeModal || document.querySelector("[role='menu']")) return
      if (event.key === "[") {
        event.preventDefault()
        if (isMobile) setMobileNavOpen(!mobileNavOpen)
        else toggleSidebarCollapsed()
      } else if (event.key === "?") {
        event.preventDefault()
        setActiveModal("help")
      }
    }

    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [activeModal, inspectStack.length, isMobile, mobileNavOpen, popInspect, setActiveModal, setMobileNavOpen, toggleSidebarCollapsed])

  const shellValue = useMemo<ShellContextValue>(
    () => ({
      isMobile,
      isNarrow,
      menuButton:
        isMobile || sidebarCollapsed ? (
          <span className="inline-flex items-center gap-0.5">
            <ToolButton icon={PanelLeftOpen} label="Expand sidebar ([)" onClick={() => (isMobile ? setMobileNavOpen(true) : toggleSidebarCollapsed())} />
            <SystemStatusPill compact side="bottom" align="start" />
          </span>
        ) : null,
    }),
    [isMobile, isNarrow, setMobileNavOpen, sidebarCollapsed, toggleSidebarCollapsed],
  )

  return (
    <TooltipProvider>
      <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
        <ModeBanner />
        <AuthGate>
          <ShellContext.Provider value={shellValue}>
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {!isMobile && !sidebarCollapsed && <Sidebar />}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <Outlet />
                </main>
              </div>
            </div>

            {isMobile && (
              <Modal open={mobileNavOpen} onOpenChange={setMobileNavOpen} title="Navigation" modalStyle="sheet-left">
                <Sidebar inDrawer />
              </Modal>
            )}

            <InspectDrawer />
            <WelcomeModal />
            <HelpDialog />
            <ProfileModal />
            <CommandSearchModal />
            <TopicsModal />
            <ToastViewport />
          </ShellContext.Provider>
        </AuthGate>
      </div>
    </TooltipProvider>
  )
}
