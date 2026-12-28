import { Outlet } from "@tanstack/react-router"
import { Hash, PanelLeftOpen, Search } from "lucide-react"
import { createContext, useContext, useEffect, useMemo, useState } from "react"
import { ModeBanner } from "@/components/mode-banner"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { ToastViewport } from "@/components/ui/toast"
import { ToolButton, TooltipProvider } from "@/components/ui/tooltip"
import { AuthGate } from "@/features/auth/auth-gate"
import { InspectDrawer } from "@/features/inspect/inspect-drawer"
import { WelcomeModal } from "@/features/onboarding/welcome-modal"
import { HelpDialog } from "@/features/shell/help-dialog"
import { ProfileModal } from "@/features/shell/profile-modal"
import { Sidebar } from "@/features/shell/sidebar"
import { SystemStatusBar } from "@/features/shell/system-status-bar"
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

function Phase1StubModals() {
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)

  if (activeModal === "search") {
    return (
      <Modal open onOpenChange={open => !open && setActiveModal(null)} title="Global search" modalStyle="command">
        <ModalBody className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
          <Search aria-hidden="true" className="size-7 text-icon" />
          <p className="text-sm font-medium text-secondary-text">Search command palette</p>
          <p className="max-w-sm text-xs">Full cross-entity search across findings, Beliefs, judgments, and topics is scheduled for Phase 4.</p>
        </ModalBody>
      </Modal>
    )
  }

  if (activeModal === "topics") {
    return (
      <Modal open onOpenChange={open => !open && setActiveModal(null)} title="All topics">
        <ModalBody className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
          <Hash aria-hidden="true" className="size-7 text-icon" />
          <p className="text-sm font-medium text-secondary-text">Topics directory</p>
          <p className="max-w-sm text-xs">
            Full Topic directory and pin management modal is scheduled for Phase 4. Currently pinned topics already appear in the sidebar.
          </p>
        </ModalBody>
      </Modal>
    )
  }

  return null
}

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
          <ToolButton icon={PanelLeftOpen} label="Expand sidebar ([)" onClick={() => (isMobile ? setMobileNavOpen(true) : toggleSidebarCollapsed())} />
        ) : null,
    }),
    [isMobile, isNarrow, setMobileNavOpen, sidebarCollapsed, toggleSidebarCollapsed],
  )

  return (
    <TooltipProvider>
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
        <ModeBanner />
        <AuthGate>
          <ShellContext.Provider value={shellValue}>
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {!isMobile && !sidebarCollapsed && <Sidebar />}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                <SystemStatusBar />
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
            <Phase1StubModals />
            <ToastViewport />
          </ShellContext.Provider>
        </AuthGate>
      </div>
    </TooltipProvider>
  )
}
