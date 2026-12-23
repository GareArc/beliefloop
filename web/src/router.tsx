import { ReviewDelivery } from "@contracts"
import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router"
import { z } from "zod"
import { WorkbenchShell } from "@/components/layout/workbench-shell"
import { ActivityPage } from "@/features/activity/activity-page"
import { AlertsPage } from "@/features/alerts/alerts-page"
import { BeliefsPage } from "@/features/beliefs/beliefs-page"
import { ConversationsPage } from "@/features/conversations/conversations-page"

const AlertsSearch = z.object({
  delivery: z.enum(ReviewDelivery).optional(),
  alertId: z.string().min(1).optional(),
  belief: z.string().min(1).optional(),
})

const rootRoute = createRootRoute({
  component: WorkbenchShell,
})

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/alerts" })
  },
})

const alertsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/alerts",
  validateSearch: input => AlertsSearch.parse(input),
  component: AlertsPage,
})

const beliefsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/beliefs",
  component: BeliefsPage,
})

const conversationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/conversations",
  component: ConversationsPage,
})

const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/activity",
  component: ActivityPage,
})

const routeTree = rootRoute.addChildren([indexRoute, alertsRoute, beliefsRoute, conversationsRoute, activityRoute])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
