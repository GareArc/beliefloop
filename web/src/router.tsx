import { Permission, SIGN_IN_ERROR_PARAM } from "@contracts/http"
import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect } from "@tanstack/react-router"
import { Activity, BookOpen, Database, Inbox, LayoutList, Users } from "lucide-react"
import { z } from "zod"
import { SetupPanel } from "@/features/onboarding/setup-panel"
import { PhasePlaceholder } from "@/features/shell/phase-placeholder"
import { useShell, WorkbenchLayout } from "@/features/shell/workbench-layout"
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
  component: () => (
    <PhasePlaceholder
      title="Inbox"
      icon={Inbox}
      phaseLabel="Phase 2"
      description="Personal unread priority findings queue, causal evidence tree, discussion composer, and one-time resolution flow."
    />
  ),
})

const findingsRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/findings",
  validateSearch: FindingsSearch,
  component: () => (
    <PhasePlaceholder
      title="All findings"
      icon={LayoutList}
      phaseLabel="Phase 2"
      description="Full published findings ledger with multi-dimensional filters, sorting, pagination, and read-state management."
    />
  ),
})

const knowledgeRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/knowledge",
  component: () => (
    <PhasePlaceholder
      title="Knowledge"
      icon={BookOpen}
      phaseLabel="Phase 3"
      description="Team Belief Space browser with Active/Retired views, kind tabs, replacement chains, and read-only inspection drawers."
    />
  ),
})

const activityRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/activity",
  component: () => (
    <PhasePlaceholder
      title="Activity"
      icon={Activity}
      phaseLabel="Phase 4"
      description="Categorized workspace activity feed and Judgment records showing aligned, no-finding, and unresolved outcomes."
    />
  ),
})

const sourcesRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/sources",
  component: () => (
    <PhasePlaceholder
      title="Data sources"
      icon={Database}
      phaseLabel="Phase 5"
      description="GitHub pull request repositories and team guidance/reference document management."
    />
  ),
})

const membersRoute = createRoute({
  getParentRoute: () => workbenchRoute,
  path: "/members",
  component: () => (
    <PhasePlaceholder
      title="Members"
      icon={Users}
      phaseLabel="Phase 5"
      requiredPermission={Permission.ManageMembers}
      description="Admin directory for updating member roles and active account status."
    />
  ),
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
