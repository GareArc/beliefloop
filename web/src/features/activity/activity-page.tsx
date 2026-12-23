import { useQuery } from "@tanstack/react-query"
import { Activity, RefreshCw } from "lucide-react"
import { fetchReadiness } from "@/api/client"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

export function ActivityPage() {
  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["readiness"],
    queryFn: ({ signal }) => fetchReadiness(signal),
    retry: false,
  })

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Activity &amp; Readiness</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live probe of the running BeliefLoop server and placeholder for resumable commit/trace SSE streams.
          </p>
        </div>

        <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw className={isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
          Refresh /readyz
        </Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2">
              <Activity className="size-4 text-inferred" />
              Live /readyz probe
            </CardTitle>
            {data ? (
              <Badge variant={data.report.ready ? "inferred" : "tension"} className="font-mono">
                HTTP {data.status}
              </Badge>
            ) : null}
          </div>
          <CardDescription>Direct response from the Hono server hosting this workbench.</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Querying /readyz…</p>
          ) : isError ? (
            <p className="text-sm text-tension">
              Could not reach /readyz: {error instanceof Error ? error.message : "unknown error"}
            </p>
          ) : data ? (
            <pre className="overflow-x-auto rounded-md border border-border bg-secondary/60 p-3.5 font-mono text-xs leading-relaxed text-foreground">
              {JSON.stringify(data.report, null, 2)}
            </pre>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
