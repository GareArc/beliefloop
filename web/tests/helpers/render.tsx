import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { render, renderHook, type RenderHookOptions, type RenderOptions } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactElement, ReactNode } from "react"
import { TooltipProvider } from "@/components/ui/tooltip"

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
      mutations: {
        retry: false,
        gcTime: 0,
      },
    },
  })
}

function createTestRouter(element: ReactElement, initialPath: string) {
  const rootRoute = createRootRoute({
    component: () => element,
  })
  // Catch-all child routes so `<Link to="/setup">` or `navigate({ to: "/setup" })` resolve cleanly in isolated tests.
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  })
  const splatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$",
    component: () => null,
  })
  const routeTree = rootRoute.addChildren([indexRoute, splatRoute])
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
}

export type RenderWithProvidersOptions = Omit<RenderOptions, "wrapper"> & {
  queryClient?: QueryClient
  initialPath?: string
  withRouter?: boolean
}

export async function renderWithProviders(
  ui: ReactElement,
  { queryClient = createTestQueryClient(), initialPath = "/inbox", withRouter = true, ...options }: RenderWithProvidersOptions = {},
) {
  const user = userEvent.setup()
  if (!withRouter) {
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
      </QueryClientProvider>
    )
    const result = render(ui, { wrapper: Wrapper, ...options })
    return { ...result, queryClient, router: null, user }
  }

  const router = createTestRouter(ui, initialPath)
  await router.load()
  const result = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
    options,
  )
  return { ...result, queryClient, router, user }
}

export function renderHookWithProviders<TResult, TProps>(
  callback: (props: TProps) => TResult,
  { queryClient = createTestQueryClient(), ...options }: Omit<RenderHookOptions<TProps>, "wrapper"> & { queryClient?: QueryClient } = {},
) {
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const result = renderHook(callback, { wrapper: Wrapper, ...options })
  return { ...result, queryClient }
}
