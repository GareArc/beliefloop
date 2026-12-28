import type { Permission } from "@contracts/http"
import { Link } from "@tanstack/react-router"
import type { LucideIcon } from "lucide-react"
import { ShieldAlert } from "lucide-react"
import { useViewer } from "@/api/hooks"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { useShell } from "@/features/shell/workbench-layout"

export function PhasePlaceholder({
  title,
  icon,
  phaseLabel,
  description,
  requiredPermission,
}: {
  title: string
  icon: LucideIcon
  phaseLabel: string
  description: string
  requiredPermission?: Permission
}) {
  const { menuButton } = useShell()
  const { session } = useViewer()
  const allowed = !requiredPermission || Boolean(session?.permissions.includes(requiredPermission))

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex min-h-[var(--bar)] flex-none items-center gap-2.5 border-b border-hairline-subtle px-6 py-2">
        {menuButton}
        <h1 className="text-base font-semibold tracking-[-0.015em] text-foreground">{title}</h1>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {!allowed ? (
          <EmptyState icon={ShieldAlert} title="Admin permission required" description="Your current role does not include permission to manage this section.">
            <Link to="/inbox">
              <Button variant="outline" size="sm">
                Back to Inbox
              </Button>
            </Link>
          </EmptyState>
        ) : (
          <EmptyState icon={icon} title={`${title} (${phaseLabel})`} description={description}>
            <Link to="/setup">
              <Button variant="outline" size="sm">
                View Workspace Setup
              </Button>
            </Link>
          </EmptyState>
        )}
      </div>
    </div>
  )
}
