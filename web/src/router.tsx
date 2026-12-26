import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet } from "@tanstack/react-router"
import { HarnessSearch } from "@/harness/search"

const rootRoute = createRootRoute({
  component: () => <Outlet />,
})

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-sm text-muted-foreground">
      BeliefLoop
    </main>
  ),
})

// A tool to check the integration and no part of the product. See docs/frontend-handoff.md.
const harnessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/harness",
  validateSearch: HarnessSearch,
  component: lazyRouteComponent(() => import("@/harness/index"), "Harness"),
})

const routeTree = rootRoute.addChildren([indexRoute, harnessRoute])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
