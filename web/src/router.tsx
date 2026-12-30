import { SIGN_IN_ERROR_PARAM } from "@beliefloop/contracts/http"
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  type RouterHistory,
  useParams,
  useSearch,
} from "@tanstack/react-router"
import { z } from "zod"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AccountWorkspace } from "@/features/account/account-workspace"
import { type ActivityTab, ActivityWorkspace } from "@/features/activity/activity-workspace"
import { FirstSetupPage } from "@/features/auth/first-setup-page"
import { FindingsWorkspace } from "@/features/findings/findings-workspace"
import { KnowledgeWorkspace } from "@/features/knowledge/knowledge-workspace"
import { MembersWorkspace } from "@/features/members/members-workspace"
import { SetupPanel } from "@/features/onboarding/setup-panel"
import { isSettingsSection } from "@/features/settings/settings-helpers"
import { SettingsWorkspace } from "@/features/settings/settings-workspace"
import { useShell, WorkbenchLayout } from "@/features/shell/workbench-layout"
import { type SourcesTab, SourcesWorkspace } from "@/features/sources/sources-workspace"
import { HarnessSearch } from "@/harness/search"

const SignInSearch = z.object({
  signInError: z.string().optional().catch(undefined),
})

const FindingsSearch = z.object({
  signInError: z.string().optional().catch(undefined),
  topic: z.string().optional().catch(undefined),
})

// A repository, and one of its pull requests, that a link opens. Example: the progress of an import.
const SourcesSearch = z.object({
  repository: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .optional()
    .catch(undefined),
  pullRequest: z.number().int().positive().optional().catch(undefined),
})

const ACTIVITY_SUB_TABS: ReadonlySet<string> = new Set<Exclude<ActivityTab, "all">>(["judgments", "publication", "intake", "feedback", "maintenance"])
const SOURCES_TABS: ReadonlySet<string> = new Set<SourcesTab>(["github", "documents"])

function InboxLayout() {
  const { ticketId } = useParams({ strict: false })
  return (
    <>
      <FindingsWorkspace mode="inbox" selectedTicketId={ticketId} />
      <Outlet />
    </>
  )
}

function AllFindingsLayout() {
  const { ticketId } = useParams({ strict: false })
  const { topic } = useSearch({ from: "/_workbench/findings" })
  return (
    <>
      <FindingsWorkspace mode="all" selectedTicketId={ticketId} initialTopicId={topic} />
      <Outlet />
    </>
  )
}

function KnowledgeLayout() {
  const { beliefId } = useParams({ strict: false })
  return (
    <>
      <KnowledgeWorkspace selectedBeliefKey={beliefId} />
      <Outlet />
    </>
  )
}

function ActivityLayout() {
  const { tab } = useParams({ strict: false })
  const activeTab: ActivityTab = tab && ACTIVITY_SUB_TABS.has(tab) ? (tab as ActivityTab) : "all"
  return (
    <>
      <ActivityWorkspace activeTab={activeTab} />
      <Outlet />
    </>
  )
}

function SourcesLayout() {
  const { tab } = useParams({ strict: false })
  const { repository, pullRequest } = useSearch({ strict: false })
  const activeTab: SourcesTab = tab === "documents" ? "documents" : "github"
  return (
    <>
      <SourcesWorkspace activeTab={activeTab} linked={repository ? { repository: repository.toLowerCase(), prNumber: pullRequest } : null} />
      <Outlet />
    </>
  )
}

function SetupPage() {
  const { menuButton } = useShell()
  return <SetupPanel menuButton={menuButton} />
}

function SettingsLayout() {
  const { section } = useParams({ strict: false })
  const activeSection = isSettingsSection(section) ? section : "models"
  return (
    <>
      <SettingsWorkspace activeSection={activeSection} />
      <Outlet />
    </>
  )
}

const EmptyOutlet = () => null

const rootRoute = createRootRoute({
  component: () => (
    <TooltipProvider>
      <Outlet />
    </TooltipProvider>
  ),
})

const workbenchRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_workbench",
  component: WorkbenchLayout,
})

const indexRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/",
  beforeLoad: ({ location }) => {
    const signInError = new URLSearchParams(location.searchStr).get(SIGN_IN_ERROR_PARAM)
    throw redirect({
      to: "/inbox",
      search: signInError ? { signInError } : {},
      replace: true,
    })
  },
})

const inboxRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/inbox",
  validateSearch: SignInSearch,
  component: InboxLayout,
})

const inboxIndexRoute = createRoute({
  getParentRoute: () => inboxRoute,
  path: "/",
  component: EmptyOutlet,
})

const inboxTicketRoute = createRoute({
  getParentRoute: () => inboxRoute,
  path: "/$ticketId",
  component: EmptyOutlet,
})

const findingsRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/findings",
  validateSearch: FindingsSearch,
  component: AllFindingsLayout,
})

const findingsIndexRoute = createRoute({
  getParentRoute: () => findingsRoute,
  path: "/",
  component: EmptyOutlet,
})

const findingsTicketRoute = createRoute({
  getParentRoute: () => findingsRoute,
  path: "/$ticketId",
  component: EmptyOutlet,
})

const knowledgeRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/knowledge",
  component: KnowledgeLayout,
})

const knowledgeIndexRoute = createRoute({
  getParentRoute: () => knowledgeRoute,
  path: "/",
  component: EmptyOutlet,
})

const knowledgeBeliefRoute = createRoute({
  getParentRoute: () => knowledgeRoute,
  path: "/$beliefId",
  component: EmptyOutlet,
})

const activityRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/activity",
  component: ActivityLayout,
})

const activityIndexRoute = createRoute({
  getParentRoute: () => activityRoute,
  path: "/",
  component: EmptyOutlet,
})

const activityTabRoute = createRoute({
  getParentRoute: () => activityRoute,
  path: "/$tab",
  beforeLoad: ({ params }) => {
    if (!ACTIVITY_SUB_TABS.has(params.tab)) {
      throw redirect({ to: "/activity", replace: true })
    }
  },
  component: EmptyOutlet,
})

const sourcesRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/sources",
  component: SourcesLayout,
})

const sourcesIndexRoute = createRoute({
  getParentRoute: () => sourcesRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/sources/$tab", params: { tab: "github" }, replace: true })
  },
  component: EmptyOutlet,
})

const sourcesTabRoute = createRoute({
  getParentRoute: () => sourcesRoute,
  path: "/$tab",
  validateSearch: SourcesSearch,
  beforeLoad: ({ params }) => {
    if (!SOURCES_TABS.has(params.tab)) {
      throw redirect({ to: "/sources/$tab", params: { tab: "github" }, replace: true })
    }
  },
  component: EmptyOutlet,
})

const membersRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/members",
  component: MembersWorkspace,
})

const settingsRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/settings",
  component: SettingsLayout,
})

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/settings/$section", params: { section: "models" }, replace: true })
  },
  component: EmptyOutlet,
})

const settingsSectionRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/$section",
  validateSearch: SignInSearch,
  beforeLoad: ({ params }) => {
    if (!isSettingsSection(params.section)) {
      throw redirect({ to: "/settings/$section", params: { section: "models" }, replace: true })
    }
  },
  component: EmptyOutlet,
})

const workspaceSetupRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/workspace-setup",
  component: SetupPage,
})

const accountRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/account",
  component: AccountWorkspace,
})

// Unauthenticated installation bootstrap and sign-in recovery page (`/setup`), targeted by `setup-code`.
const firstSetupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  validateSearch: SignInSearch,
  component: FirstSetupPage,
})

// A tool to check the integration and no part of the product. See docs/frontend-handoff.md.
const harnessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/harness",
  validateSearch: HarnessSearch,
  component: lazyRouteComponent(() => import("@/harness/index"), "Harness"),
})

export const routeTree = rootRoute.addChildren([
  workbenchRoute.addChildren([
    indexRoute,
    inboxRoute.addChildren([inboxIndexRoute, inboxTicketRoute]),
    findingsRoute.addChildren([findingsIndexRoute, findingsTicketRoute]),
    knowledgeRoute.addChildren([knowledgeIndexRoute, knowledgeBeliefRoute]),
    activityRoute.addChildren([activityIndexRoute, activityTabRoute]),
    sourcesRoute.addChildren([sourcesIndexRoute, sourcesTabRoute]),
    membersRoute,
    settingsRoute.addChildren([settingsIndexRoute, settingsSectionRoute]),
    workspaceSetupRoute,
    accountRoute,
  ]),
  firstSetupRoute,
  harnessRoute,
])

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history && { history }),
    defaultPreload: "intent",
  })
}

export const router = createAppRouter()

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
