import { Link, Outlet, useRouterState } from "@tanstack/react-router"
import { Inbox, PanelLeftOpen } from "lucide-react"
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useApiQuery } from "@/api/hooks"
import { ModeBanner } from "@/components/mode-banner"
import { Modal } from "@/components/ui/dialog"
import { ToastViewport } from "@/components/ui/toast"
import { ToolButton, Tooltip } from "@/components/ui/tooltip"
import { AuthGate } from "@/features/auth/auth-gate"
import { InspectDrawer } from "@/features/inspect/inspect-drawer"
import { WelcomeModal } from "@/features/onboarding/welcome-modal"
import { CommandSearchModal } from "@/features/search/command-search-modal"
import { HelpDialog } from "@/features/shell/help-dialog"
import { ProfileModal } from "@/features/shell/profile-modal"
import { formatUnreadBadgeCount, isInboxPath } from "@/features/shell/shell-helpers"
import { Sidebar } from "@/features/shell/sidebar"
import { SystemStatusIndicator } from "@/features/shell/system-status-bar"
import { TopicsModal } from "@/features/topics/topics-modal"
import { useI18n } from "@/i18n"
import { normalizeLocale } from "@/i18n/catalog"
import { useUiStore } from "@/store/ui"

// Hydrates authenticated member language & timeZone preferences from the server into client UI state.
function PreferencesSync() {
  const { data: prefs } = useApiQuery("getPreferences")
  const setLocale = useUiStore(state => state.setLocale)
  const setTimeZone = useUiStore(state => state.setTimeZone)
  const prevServerLang = useRef<string | null | undefined>(undefined)

  useEffect(() => {
    if (!prefs) return
    setTimeZone(prefs.timeZone)
    if (prevServerLang.current === undefined) {
      // On first load, apply any saved server language without wiping a pre-login choice when server has none yet.
      if (prefs.language !== null) {
        setLocale(normalizeLocale(prefs.language))
      }
    } else if (prevServerLang.current !== prefs.language) {
      setLocale(normalizeLocale(prefs.language))
    }
    prevServerLang.current = prefs.language
  }, [prefs, setLocale, setTimeZone])

  return null
}

type ShellContextValue = {
  isMobile: boolean
  isNarrow: boolean
  menuButton: React.ReactNode
  statusIndicator: React.ReactNode
}

const ShellContext = createContext<ShellContextValue>({
  isMobile: false,
  isNarrow: false,
  menuButton: null,
  statusIndicator: null,
})

export const useShell = () => useContext(ShellContext)

function AuthenticatedWorkbenchShell() {
  const { t } = useI18n()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const sidebarCollapsed = useUiStore(state => state.sidebarCollapsed)
  const toggleSidebarCollapsed = useUiStore(state => state.toggleSidebarCollapsed)
  const mobileNavOpen = useUiStore(state => state.mobileNavOpen)
  const setMobileNavOpen = useUiStore(state => state.setMobileNavOpen)
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)

  const { data: session } = useApiQuery("getSession")
  const inboxCounts = useApiQuery("countFindings", { query: { delivery: "notify" } }, { enabled: Boolean(session) })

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
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable='true']") || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (activeModal || document.querySelector("[role='menu'], [role='dialog'], [role='alertdialog']")) return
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
  }, [activeModal, isMobile, mobileNavOpen, setActiveModal, setMobileNavOpen, toggleSidebarCollapsed])

  const unreadPriority = inboxCounts.data?.unread ?? 0
  const unreadBadge = formatUnreadBadgeCount(unreadPriority)
  const showInboxCapsule = Boolean(unreadBadge) && !isInboxPath(pathname)

  const shellValue = useMemo<ShellContextValue>(
    () => ({
      isMobile,
      isNarrow,
      menuButton:
        isMobile || sidebarCollapsed ? (
          <span className="inline-flex items-center gap-1.5">
            <ToolButton icon={PanelLeftOpen} label={t("shell.expandSidebar")} onClick={() => (isMobile ? setMobileNavOpen(true) : toggleSidebarCollapsed())} />
            {showInboxCapsule && unreadBadge && (
              <Tooltip content={t("shell.inboxCapsuleTooltip", { count: unreadPriority })} side="bottom">
                <Link
                  to="/inbox"
                  aria-label={t("shell.inboxCapsuleAria", { count: unreadPriority })}
                  className="inline-flex h-6 flex-none items-center gap-1 rounded-full bg-primary px-2 text-[11px] font-semibold leading-none text-primary-foreground tabular-nums transition-colors duration-150 hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                >
                  <Inbox aria-hidden="true" className="size-3.5 flex-none" strokeWidth={2} />
                  <span>{unreadBadge}</span>
                </Link>
              </Tooltip>
            )}
          </span>
        ) : null,
      statusIndicator: <SystemStatusIndicator />,
    }),
    [isMobile, isNarrow, setMobileNavOpen, showInboxCapsule, sidebarCollapsed, t, toggleSidebarCollapsed, unreadBadge, unreadPriority],
  )

  return (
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
  )
}

export function WorkbenchLayout() {
  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
      <ModeBanner />
      <AuthGate>
        <PreferencesSync />
        <AuthenticatedWorkbenchShell />
      </AuthGate>
    </div>
  )
}
