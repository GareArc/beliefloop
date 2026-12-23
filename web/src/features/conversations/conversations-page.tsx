import { MessageSquare } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useWorkbenchStore } from "@/store/workbench"

export function ConversationsPage() {
  const selectedAlertIds = useWorkbenchStore(state => state.selectedAlertIds)
  const clearAlertSelection = useWorkbenchStore(state => state.clearAlertSelection)

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Conversation</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Read-only Q&amp;A and explicit human feedback submission. Nothing writes to Belief Space until explicitly confirmed.
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2">
              <MessageSquare className="size-4 text-asserted" />
              Conversation workspace awaiting M6 Interaction endpoints
            </CardTitle>
            {selectedAlertIds.length > 0 ? (
              <Button size="sm" variant="outline" onClick={clearAlertSelection}>
                Clear {selectedAlertIds.length} selected
              </Button>
            ) : null}
          </div>
          <CardDescription>
            A Conversation can reference any number of Alerts and exact Belief revisions, then submit one immutable HumanSignal.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Referenced Alerts:</span>
          {selectedAlertIds.length === 0 ? (
            <Badge variant="secondary">None selected</Badge>
          ) : (
            selectedAlertIds.map(id => (
              <Badge key={id} variant="asserted" className="font-mono">
                {id}
              </Badge>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  )
}
