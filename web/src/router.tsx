import { SIGN_IN_ERROR_PARAM } from "@contracts/http"
import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect, useSearch } from "@tanstack/react-router"
import { z } from "zod"
import { ActivityWorkspace } from "@/features/activity/activity-workspace"
import { FindingsWorkspace } from "@/features/findings/findings-workspace"
import { KnowledgeWorkspace } from "@/features/knowledge/knowledge-workspace"
import { MembersWorkspace } from "@/features/members/members-workspace"
import { SetupPanel } from "@/features/onboarding/setup-panel"
import { useShell, WorkbenchLayout } from "@/features/shell/workbench-layout"
import { SourcesWorkspace } from "@/features/sources/sources-workspace"
import { HarnessSearch } from "@/harness/search"

const InboxSearch = z.object({
  signInError: z.string().optional().catch(undefined),
  ticket: z.string().optional().catch(undefined),
})

const FindingsSearch = z.object({
  signInError: z.string().optional().catch(undefined),
  topic: z.string().optional().catch(undefined),
  ticket: z.string().optional().catch(undefined),
})

const KnowledgeSearch = z.object({
  belief: z.string().optional().catch(undefined),
})

const ActivitySearch = z.object({
  tab: z.enum(["all", "judgments", "publication", "intake", "feedback", "maintenance"]).optional().catch(undefined),
})

const SourcesSearch = z.object({
  tab: z.enum(["github", "documents"]).optional().catch(undefined),
})

function InboxPage() {
  const { ticket } = useSearch({ from: "/_workbench/inbox" })
  return <FindingsWorkspace mode="inbox" selectedTicketId={ticket} />
}

function AllFindingsPage() {
  const { ticket, topic } = useSearch({ from: "/_workbench/findings" })
  return <FindingsWorkspace mode="all" selectedTicketId={ticket} initialTopicId={topic} />
}

function KnowledgePage() {
  const { belief } = useSearch({ from: "/_workbench/knowledge" })
  return <KnowledgeWorkspace selectedBeliefKey={belief} />
}

function ActivityPage() {
  const { tab } = useSearch({ from: "/_workbench/activity" })
  return <ActivityWorkspace activeTab={tab ?? "all"} />
}

function SourcesPage() {
  const { tab } = useSearch({ from: "/_workbench/sources" })
  return <SourcesWorkspace activeTab={tab ?? "github"} />
}

function SetupPage() {
  const { menuButton } = useShell()
  return <SetupPanel menuButton={menuButton} />
}

const rootRoute = createRootRoute({
  component: () => <Outlet />,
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
  validateSearch: InboxSearch,
  component: InboxPage,
})

const findingsRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/findings",
  validateSearch: FindingsSearch,
  component: AllFindingsPage,
})

const knowledgeRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/knowledge",
  validateSearch: KnowledgeSearch,
  component: KnowledgePage,
})

const activityRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/activity",
  validateSearch: ActivitySearch,
  component: ActivityPage,
})

const sourcesRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/sources",
  validateSearch: SourcesSearch,
  component: SourcesPage,
})

const membersRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/members",
  component: MembersWorkspace,
})

const setupRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/setup",
  component: SetupPage,
})

// A tool to check the integration and no part of the product. See docs/frontend-handoff.md.
const harnessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/harness",
  validateSearch: HarnessSearch,
  component: lazyRouteComponent(() => import("@/harness/index"), "Harness"),
})

const routeTree = rootRoute.addChildren([
  workbenchRoute.addChildren([indexRoute, inboxRoute, findingsRoute, knowledgeRoute, activityRoute, sourcesRoute, membersRoute, setupRoute]),
  harnessRoute,
])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
