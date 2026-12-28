import { Permission } from "@beliefloop/contracts/http"
import { ShieldAlert } from "lucide-react"
import { useViewer } from "@/api/hooks"
import { EmptyState } from "@/components/ui/empty-state"
import { ModelProvidersPanel } from "@/features/model-providers/model-providers-panel"
import { useShell } from "@/features/shell/workbench-layout"

// The frame of the panel until the page with all settings has it as a section. See docs/frontend-handoff.md.
export function ModelsPage() {
  const { menuButton } = useShell()
  const { session } = useViewer()
  const isAdmin = session?.permissions.includes(Permission.ManageWorkspace) ?? false
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Settings · Models</h1>
      </header>
      {isAdmin ? (
        <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-4xl px-6 py-6 pb-16">
            <ModelProvidersPanel />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState icon={ShieldAlert} title="Admin access required" description="Only workspace Admins can see and change the models." />
        </div>
      )}
    </div>
  )
}
