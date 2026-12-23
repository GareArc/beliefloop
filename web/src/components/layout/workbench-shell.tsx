import { useQuery } from "@tanstack/react-query"
import { Link, Outlet } from "@tanstack/react-router"
import { Activity, Bell, Layers, MessageSquare } from "lucide-react"
import { fetchReadiness } from "@/api/client"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { useWorkbenchStore } from "@/store/workbench"

const NAV_ITEMS = [
  { to: "/alerts", label: "Alerts", icon: Bell },
  { to: "/beliefs", label: "Belief Space", icon: Layers },
  { to: "/conversations", label: "Conversation", icon: MessageSquare },
  { to: "/activity", label: "Activity", icon: Activity },
] as const

function BrandMark() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 36" className="h-6 w-8 shrink-0" aria-hidden="true">
      <circle cx="13.5" cy="18" r="11" stroke="#638bc7" strokeWidth="2.3" fill="none" />
      <circle cx="34.5" cy="18" r="11" stroke="#9675c9" strokeWidth="2.3" fill="none" />
      <circle cx="13.5" cy="7" r="2.3" fill="#638bc7" stroke="#fff" strokeWidth="0.8" />
      <circle cx="34.5" cy="29" r="2.3" fill="#9675c9" stroke="#fff" strokeWidth="0.8" />
      <rect
        x="19.7"
        y="13.7"
        height="8.6"
        width="8.6"
        rx="1.8"
        transform="rotate(45 24 18)"
        fill="#8562b8"
        stroke="#fff"
        strokeWidth="1.4"
      />
    </svg>
  )
}

function ReadinessPill() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["readiness"],
    queryFn: ({ signal }) => fetchReadiness(signal),
    refetchInterval: 15_000,
    retry: false,
  })

  if (isLoading) {
    return (
      <Badge variant="secondary" className="font-mono">
        Checking /readyz
      </Badge>
    )
  }

  if (isError || !data) {
    return (
      <Badge variant="tension" className="font-mono">
        API unreachable
      </Badge>
    )
  }

  return data.report.ready ? (
    <Badge variant="inferred" className="font-mono">
      Core + Memory ready
    </Badge>
  ) : (
    <Badge variant="tension" className="font-mono">
      Degraded ({data.status})
    </Badge>
  )
}

export function WorkbenchShell() {
  const selectedAlerts = useWorkbenchStore(state => state.selectedAlertIds.length)

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-border bg-card/95 px-5 backdrop-blur-xs">
        <div className="flex items-center gap-2.5">
          <BrandMark />
          <span className="text-sm font-semibold tracking-tight">
            Belief<span className="text-asserted">Loop</span>
          </span>
          <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            workbench
          </span>
        </div>
        <ReadinessPill />
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-6 px-5 py-6">
        <aside className="w-52 shrink-0">
          <nav aria-label="Workbench sections" className="flex flex-col gap-1">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <Link
                key={to}
                to={to}
                className={cn(
                  "flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
                )}
                activeProps={{
                  className: "bg-accent text-foreground hover:bg-accent",
                }}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="size-4" />
                  {label}
                </span>
                {to === "/conversations" && selectedAlerts > 0 ? (
                  <Badge variant="asserted" className="font-mono text-[11px]">
                    {selectedAlerts}
                  </Badge>
                ) : null}
              </Link>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
