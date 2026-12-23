import { ReviewDelivery } from "@contracts"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { Bell, GitCompareArrows } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { type TensionViewMode, useWorkbenchStore } from "@/store/workbench"

const DELIVERY_FILTERS = [
  { value: undefined, label: "All deliveries" },
  { value: ReviewDelivery.Notify, label: "Notified" },
  { value: ReviewDelivery.Board, label: "Feed only" },
] as const

const TENSION_MODES: { value: TensionViewMode; label: string }[] = [
  { value: "change_vs_context", label: "Change vs Context" },
  { value: "observed_vs_asserted", label: "Observed vs Asserted" },
]

export function AlertsPage() {
  const search = useSearch({ from: "/alerts" })
  const navigate = useNavigate({ from: "/alerts" })
  const tensionViewMode = useWorkbenchStore(state => state.tensionViewMode)
  const setTensionViewMode = useWorkbenchStore(state => state.setTensionViewMode)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Alerts</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Point-in-time questions published from recorded Judgments, grounded in exact Belief revisions and Sources.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md border border-border bg-card p-1">
            {DELIVERY_FILTERS.map(({ value, label }) => {
              const active = search.delivery === value
              return (
                <Button
                  key={label}
                  size="sm"
                  variant={active ? "default" : "ghost"}
                  onClick={() =>
                    void navigate({
                      search: prev => ({ ...prev, delivery: value }),
                    })
                  }
                >
                  {label}
                </Button>
              )
            })}
          </div>

          <div className="flex items-center gap-1 rounded-md border border-border bg-card p-1">
            <GitCompareArrows className="ml-1.5 size-3.5 text-muted-foreground" />
            {TENSION_MODES.map(({ value, label }) => (
              <Button
                key={value}
                size="sm"
                variant={tensionViewMode === value ? "secondary" : "ghost"}
                onClick={() => setTensionViewMode(value)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2">
              <Bell className="size-4 text-tension" />
              Alert feed awaiting M6 Review Desk endpoints
            </CardTitle>
            <Badge variant="tension">Shell ready · no simulated findings</Badge>
          </div>
          <CardDescription>
            Alerts will stream here once Interaction (M6) exposes published Reviews and Trace resolution over HTTP/SSE.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Active filter:</span>
          <Badge variant="outline" className="font-mono">
            delivery={search.delivery ?? "all"}
          </Badge>
          <Badge variant="outline" className="font-mono">
            view={tensionViewMode}
          </Badge>
          {search.belief ? (
            <Badge variant="outline" className="font-mono">
              belief={search.belief}
            </Badge>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
