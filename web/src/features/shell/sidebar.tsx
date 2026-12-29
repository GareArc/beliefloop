import { Authentication, Permission } from "@beliefloop/contracts/http"
import { Link, useRouterState } from "@tanstack/react-router"
import {
  Activity,
  BookOpen,
  Check,
  ChevronsUpDown,
  CircleHelp,
  Compass,
  Database,
  Ellipsis,
  Hash,
  Inbox,
  LayoutList,
  LogOut,
  Moon,
  PanelLeftClose,
  PinOff,
  Search,
  Settings,
  UserCog,
  Users,
} from "lucide-react"
import { signOut } from "@/api/client"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { Brand } from "@/components/domain/brand"
import { MemberAvatar } from "@/components/domain/member-avatar"
import {
  Dropdown,
  DropdownItem,
  DropdownLabel,
  DropdownRadioGroup,
  DropdownRadioItem,
  DropdownSeparator,
  DropdownSwitchItem,
} from "@/components/ui/dropdown-menu"
import { Progress } from "@/components/ui/progress"
import { ToolButton, Tooltip } from "@/components/ui/tooltip"
import { SystemStatusPill } from "@/features/shell/system-status-bar"
import { type Locale, SUPPORTED_LOCALES, useI18n } from "@/i18n"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const SETUP_STEP_KEYS = ["guidance", "repository", "ingestion", "knowledge"] as const

function navLinkClass(active: boolean): string {
  return cn(
    "mb-0.5 flex min-h-[38px] w-full items-center gap-[11px] rounded-[var(--radius)] px-3 py-2 text-sm font-normal transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
    active ? "bg-accent font-semibold text-purple" : "text-secondary-text hover:bg-navhover hover:text-foreground",
  )
}

function isRouteActive(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`)
}

export function Sidebar({ inDrawer = false }: { inDrawer?: boolean }) {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const activeTopicId = new URLSearchParams(searchStr).get("topic")

  const { session, member, members, select } = useViewer()
  const inboxCounts = useApiQuery("countFindings", { query: { delivery: "notify" } }, { enabled: Boolean(session) })
  const pinnedTopics = useApiQuery("listTopics", { query: { pinned: true } }, { enabled: Boolean(session) })
  const setup = useApiQuery("getSetup", undefined, {
    enabled: Boolean(session && session.setupCompletedAt === null && session.permissions.includes(Permission.ManageWorkspace)),
  })
  const unpinTopic = useApiMutation("pinTopic")
  const updatePreferences = useApiMutation("updatePreferences")

  const theme = useUiStore(state => state.theme)
  const setTheme = useUiStore(state => state.setTheme)
  const { locale, storedLocale, setLocale, t } = useI18n()
  const toggleSidebarCollapsed = useUiStore(state => state.toggleSidebarCollapsed)
  const setMobileNavOpen = useUiStore(state => state.setMobileNavOpen)
  const setActiveModal = useUiStore(state => state.setActiveModal)
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  if (!session || !member) return null

  const canManageWorkspace = session.permissions.includes(Permission.ManageWorkspace)
  const canManageSources = session.permissions.includes(Permission.ManageSources)
  const canManageMembers = session.permissions.includes(Permission.ManageMembers)
  const isSimulated = session.authentication === Authentication.Simulated

  const unreadPriority = inboxCounts.data?.unread ?? 0
  const pinnedItems = pinnedTopics.data?.items ?? []

  const closeMobile = () => {
    if (inDrawer) setMobileNavOpen(false)
  }

  const openModal = (modal: "search" | "topics" | "help" | "profile") => {
    closeMobile()
    setActiveModal(modal)
  }

  const handleSignOut = async () => {
    try {
      await signOut()
      window.location.reload()
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Sign-out failed")
    }
  }

  const handleUnpin = (topicId: string, topicName: string) => {
    unpinTopic.mutate(
      { params: { topicId }, body: { pinned: false } },
      {
        onSuccess: () => showToast(`Unpinned #${topicName}`),
        onError: error => showToast(error.message),
      },
    )
  }

  const handleLanguageChange = (next: Locale) => {
    const previous = storedLocale
    setLocale(next)
    updatePreferences.mutate(
      { body: { language: next } },
      {
        onError: error => {
          setLocale(previous)
          showErrorToast(error)
        },
      },
    )
  }

  const setupDoneCount = setup.data ? SETUP_STEP_KEYS.filter(key => setup.data.steps[key].state === "done").length : 0

  return (
    <nav
      aria-label="Workspace navigation"
      className={cn(
        "flex h-full flex-none flex-col bg-sidebar text-secondary-text",
        inDrawer ? "w-full min-h-0 flex-1" : "w-[var(--rail)] border-r border-hairline-subtle",
      )}
    >
      {/* Workspace & Account menu */}
      <div className="flex flex-none items-center gap-1 px-2.5 pt-3 pb-2">
        <Dropdown
          trigger={
            <button
              type="button"
              aria-label={`${session.workspace.name} · ${member.name}, workspace menu`}
              className="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[var(--radius)] py-1 pr-1.5 pl-2 text-left text-foreground transition-colors duration-150 hover:bg-navhover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] data-[state=open]:bg-navhover"
            >
              <MemberAvatar member={member} size="lg" />
              <span className="flex min-w-0 flex-1 flex-col leading-snug">
                <strong className="truncate text-[0.8125rem] font-semibold tracking-[-0.01em] text-foreground">{session.workspace.name}</strong>
                <small className="truncate text-xs text-muted-foreground">
                  {member.name}
                  {member.title ? ` · ${member.title}` : ` · ${member.role}`}
                </small>
              </span>
              <ChevronsUpDown aria-hidden="true" className="size-3.5 flex-none text-icon" strokeWidth={1.8} />
            </button>
          }
        >
          <DropdownLabel>
            <div className="flex items-center gap-2.5">
              <MemberAvatar member={member} size="lg" />
              <div className="flex min-w-0 flex-col">
                <strong className="truncate font-semibold text-foreground">
                  {member.name} · {member.role === "admin" ? "Admin" : "Member"}
                </strong>
                <span className="truncate text-xs text-muted-foreground">{member.email ?? (isSimulated ? "Simulated account" : member.id)}</span>
              </div>
            </div>
          </DropdownLabel>
          <DropdownSeparator />
          <DropdownLabel>Workspace</DropdownLabel>
          <DropdownItem asChild onSelect={closeMobile}>
            <Link to="/activity">
              <Activity aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
              <span className="flex min-w-0 flex-1 items-center gap-2">Activity</span>
              {isRouteActive(pathname, "/activity") && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
            </Link>
          </DropdownItem>
          <DropdownItem asChild onSelect={closeMobile}>
            <Link to="/sources">
              <Database aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
              <span className="flex min-w-0 flex-1 items-center gap-2">
                Data sources
                {!canManageSources && <span className="ml-1.5 text-[11px] text-muted-foreground">(read-only)</span>}
              </span>
              {isRouteActive(pathname, "/sources") && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
            </Link>
          </DropdownItem>
          {canManageMembers && (
            <DropdownItem asChild onSelect={closeMobile}>
              <Link to="/members">
                <Users aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
                <span className="flex min-w-0 flex-1 items-center gap-2">Members</span>
                {isRouteActive(pathname, "/members") && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
              </Link>
            </DropdownItem>
          )}
          {canManageWorkspace && (
            <DropdownItem asChild onSelect={closeMobile}>
              <Link to="/settings">
                <Settings aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
                <span className="flex min-w-0 flex-1 items-center gap-2">Settings</span>
                {isRouteActive(pathname, "/settings") && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
              </Link>
            </DropdownItem>
          )}
          {(canManageWorkspace || session.setupCompletedAt === null) && (
            <DropdownItem asChild onSelect={closeMobile}>
              <Link to="/workspace-setup">
                <Compass aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
                <span className="flex min-w-0 flex-1 items-center gap-2">Workspace setup</span>
                {isRouteActive(pathname, "/workspace-setup") && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
              </Link>
            </DropdownItem>
          )}
          <DropdownItem asChild onSelect={closeMobile}>
            <Link to="/account">
              <UserCog aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
              <span className="flex min-w-0 flex-1 items-center gap-2">Account & preferences</span>
              {isRouteActive(pathname, "/account") && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
            </Link>
          </DropdownItem>

          {isSimulated && members.length > 0 && (
            <>
              <DropdownSeparator />
              <DropdownLabel>Simulated viewer</DropdownLabel>
              <DropdownRadioGroup
                value={member.id}
                onValueChange={nextId => {
                  const candidate = members.find(m => m.id === nextId)
                  if (!candidate || candidate.id === member.id) return
                  select(candidate.id)
                  showToast(`Switched viewer to ${candidate.name}`)
                }}
              >
                {members.map(candidate => (
                  <DropdownRadioItem key={candidate.id} value={candidate.id}>
                    <MemberAvatar member={candidate} size="xs" />
                    <span className="min-w-0 flex-1 truncate">
                      {candidate.name}
                      <span className="ml-1 text-xs text-muted-foreground">({candidate.role})</span>
                    </span>
                  </DropdownRadioItem>
                ))}
              </DropdownRadioGroup>
            </>
          )}

          {session.features.signOut && (
            <>
              <DropdownSeparator />
              <DropdownItem icon={LogOut} danger onSelect={() => void handleSignOut()}>
                Sign out
              </DropdownItem>
            </>
          )}
        </Dropdown>

        {!inDrawer && <ToolButton icon={PanelLeftClose} label="Collapse sidebar ([)" onClick={toggleSidebarCollapsed} />}
      </div>

      {/* Global search trigger */}
      <div className="flex-none px-2.5 pb-1">
        <button
          type="button"
          aria-label="Global search"
          aria-keyshortcuts="Meta+k Control+k"
          onClick={() => openModal("search")}
          className={navLinkClass(false)}
        >
          <Search aria-hidden="true" className="size-[17px] flex-none text-icon" strokeWidth={1.8} />
          <span>Search</span>
          <kbd className="ml-auto font-sans text-xs font-medium text-muted-foreground">⌘ K</kbd>
        </button>
      </div>

      {/* Primary nav & pinned topics */}
      <div className="bl-scroll flex-1 overflow-y-auto px-2.5">
        <Link
          to="/inbox"
          onClick={closeMobile}
          aria-current={isRouteActive(pathname, "/inbox") || pathname === "/" ? "page" : undefined}
          className={navLinkClass(isRouteActive(pathname, "/inbox") || pathname === "/")}
        >
          <Inbox
            aria-hidden="true"
            className={cn("size-[17px] flex-none", isRouteActive(pathname, "/inbox") || pathname === "/" ? "text-purple" : "text-icon")}
            strokeWidth={1.8}
          />
          <span>Inbox</span>
          {unreadPriority > 0 && (
            <Tooltip content="Unread priority findings" side="right">
              <span
                className={cn(
                  "ml-auto min-w-5 text-center text-xs font-medium tabular-nums",
                  isRouteActive(pathname, "/inbox") || pathname === "/" ? "text-purple" : "text-muted-foreground",
                )}
              >
                {unreadPriority}
              </span>
            </Tooltip>
          )}
        </Link>

        <Link
          to="/findings"
          onClick={closeMobile}
          aria-current={isRouteActive(pathname, "/findings") && !activeTopicId ? "page" : undefined}
          className={navLinkClass(isRouteActive(pathname, "/findings") && !activeTopicId)}
        >
          <LayoutList
            aria-hidden="true"
            className={cn("size-[17px] flex-none", isRouteActive(pathname, "/findings") && !activeTopicId ? "text-purple" : "text-icon")}
            strokeWidth={1.8}
          />
          <span>All findings</span>
        </Link>

        <Link
          to="/knowledge"
          onClick={closeMobile}
          aria-current={isRouteActive(pathname, "/knowledge") ? "page" : undefined}
          className={navLinkClass(isRouteActive(pathname, "/knowledge"))}
        >
          <BookOpen
            aria-hidden="true"
            className={cn("size-[17px] flex-none", isRouteActive(pathname, "/knowledge") ? "text-purple" : "text-icon")}
            strokeWidth={1.8}
          />
          <span>Knowledge</span>
        </Link>

        {pinnedItems.length > 0 ? (
          <div className="mt-5">
            <div className="mb-1 flex min-h-7 items-center justify-between pr-1 pl-3 text-xs font-medium text-muted-foreground">
              <button type="button" onClick={() => openModal("topics")} className="cursor-pointer transition-colors hover:text-foreground">
                Topics
              </button>
              <ToolButton icon={Ellipsis} iconSize={15} label="All topics" onClick={() => openModal("topics")} className="size-6" />
            </div>
            {pinnedItems.map(topic => {
              const selected = isRouteActive(pathname, "/findings") && activeTopicId === topic.id
              return (
                <div
                  key={topic.id}
                  className={cn(
                    "group flex items-center rounded-[var(--radius)] pr-1.5 transition-colors duration-150",
                    selected ? "bg-accent text-purple" : "text-secondary-text hover:bg-navhover hover:text-foreground",
                  )}
                >
                  <Link
                    to="/findings"
                    search={{ topic: topic.id }}
                    onClick={closeMobile}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 py-1.5 pl-3 pr-1 text-sm font-medium text-inherit"
                  >
                    <Hash aria-hidden="true" className={cn("size-4 flex-none", selected ? "text-purple" : "text-icon")} strokeWidth={1.8} />
                    <span className="truncate">{topic.name}</span>
                    {topic.unreadPriority > 0 && <span className="ml-auto text-xs tabular-nums text-muted-foreground">{topic.unreadPriority}</span>}
                  </Link>
                  <ToolButton
                    icon={PinOff}
                    iconSize={13}
                    label={`Unpin ${topic.name}`}
                    disabled={unpinTopic.isPending}
                    onClick={() => handleUnpin(topic.id, topic.name)}
                    className="size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  />
                </div>
              )
            })}
          </div>
        ) : (
          <button type="button" onClick={() => openModal("topics")} className={cn(navLinkClass(false), "mt-3")}>
            <Hash aria-hidden="true" className="size-[17px] flex-none text-icon" strokeWidth={1.8} />
            <span>Topics</span>
          </button>
        )}
      </div>

      {/* Bottom setup entry + brand utility menu */}
      <div className="flex-none bg-sidebar px-2.5 pt-2">
        {session.setupCompletedAt === null && canManageWorkspace && (
          <Link
            to="/workspace-setup"
            onClick={closeMobile}
            className="mb-1.5 flex w-full flex-col gap-2 rounded-[8px] bg-navhover px-3 py-2.5 text-left text-foreground transition-colors hover:bg-selected"
          >
            <div className="flex items-center gap-2">
              <Compass aria-hidden="true" className="size-[15px] flex-none text-purple" strokeWidth={1.8} />
              <strong className="text-xs font-semibold text-foreground">Workspace setup</strong>
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">{setupDoneCount}/4</span>
            </div>
            <Progress value={setupDoneCount} max={4} segments={4} label="Workspace setup progress" valueText={`${setupDoneCount} of 4 steps done`} />
          </Link>
        )}

        <div className="mt-1 flex items-center justify-between gap-1.5 pt-1 pb-3">
          <Dropdown
            side="top"
            triggerTooltip="App menu"
            trigger={
              <button
                type="button"
                aria-label="BeliefLoop menu"
                className="inline-flex min-h-9 cursor-pointer items-center justify-center rounded-[var(--radius)] px-3 py-1.5 transition-colors hover:bg-navhover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] data-[state=open]:bg-navhover"
              >
                <Brand />
              </button>
            }
          >
            <DropdownItem icon={CircleHelp} onSelect={() => openModal("help")}>
              <span>Help & shortcuts</span>
              <kbd className="ml-auto font-sans text-xs text-muted-foreground">?</kbd>
            </DropdownItem>
            <DropdownSeparator />
            <DropdownSwitchItem icon={Moon} label="Dark mode" checked={theme === "dark"} onCheckedChange={dark => setTheme(dark ? "dark" : "light")} />
            <DropdownSeparator />
            <DropdownLabel>{t("common.language")}</DropdownLabel>
            <DropdownRadioGroup value={locale} onValueChange={next => handleLanguageChange(next as Locale)}>
              {SUPPORTED_LOCALES.map(code => (
                <DropdownRadioItem key={code} value={code}>
                  {t(code === "en" ? "common.language.en" : "common.language.zh-CN")}
                </DropdownRadioItem>
              ))}
            </DropdownRadioGroup>
          </Dropdown>

          <SystemStatusPill side="top" align="start" onNavigate={closeMobile} />
        </div>
      </div>
    </nav>
  )
}
