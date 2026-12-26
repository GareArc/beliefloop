import { Permission } from "@contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { FileText, GitPullRequest, Lock } from "lucide-react"
import { useApiQuery, useViewer } from "@/api/hooks"
import { useShell } from "@/features/shell/workbench-layout"
import { DocumentsPanel } from "@/features/sources/documents-panel"
import { RepositoriesPanel } from "@/features/sources/repositories-panel"
import { cn } from "@/lib/utils"

export type SourcesTab = "github" | "documents"

export function SourcesWorkspace({ activeTab = "github" }: { activeTab?: SourcesTab }) {
  const navigate = useNavigate()
  const { menuButton } = useShell()
  const { session } = useViewer()

  const canManageSources = Boolean(session?.permissions.includes(Permission.ManageSources))
  const capabilitiesQuery = useApiQuery("getIntakeCapabilities")
  const reposCountQuery = useApiQuery("listRepositories", { query: { archived: false } })
  const docsCountQuery = useApiQuery("listDocuments")

  const repoCount = reposCountQuery.data?.repositories.length
  const docCount = docsCountQuery.data?.documents.length

  const setTab = (tab: SourcesTab) => {
    void navigate({ to: "/sources", search: tab === "github" ? {} : { tab } })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header bar */}
      <header className="flex h-[var(--bar)] flex-none items-center gap-2.5 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Data sources</h1>
        {!canManageSources && (
          <span className="inline-flex items-center gap-1 rounded-full bg-inset px-2 py-0.5 text-xs font-medium text-muted-foreground">
            <Lock aria-hidden="true" className="size-3" />
            <span>Read-only</span>
          </span>
        )}
      </header>

      {/* Subbar tabs */}
      <div className="flex flex-none items-center border-b border-hairline-subtle px-5">
        <div role="tablist" aria-label="Data source categories" className="-mb-px flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "github"}
            onClick={() => setTab("github")}
            className={cn(
              "inline-flex flex-none cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-[0.8125rem] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
              activeTab === "github" ? "border-purple font-semibold text-purple" : "border-transparent text-secondary-text hover:text-foreground",
            )}
          >
            <GitPullRequest aria-hidden="true" className="size-4" />
            <span>GitHub pull requests</span>
            {repoCount !== undefined && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.2 text-[11px] tabular-nums",
                  activeTab === "github" ? "bg-accent text-purple" : "bg-inset text-muted-foreground",
                )}
              >
                {repoCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "documents"}
            onClick={() => setTab("documents")}
            className={cn(
              "inline-flex flex-none cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-[0.8125rem] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
              activeTab === "documents" ? "border-purple font-semibold text-purple" : "border-transparent text-secondary-text hover:text-foreground",
            )}
          >
            <FileText aria-hidden="true" className="size-4" />
            <span>Team documents</span>
            {docCount !== undefined && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.2 text-[11px] tabular-nums",
                  activeTab === "documents" ? "bg-accent text-purple" : "bg-inset text-muted-foreground",
                )}
              >
                {docCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Main scroll body */}
      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-6 py-6">
          {activeTab === "github" ? (
            <RepositoriesPanel canManageSources={canManageSources} capabilities={capabilitiesQuery.data?.github} />
          ) : (
            <DocumentsPanel canManageSources={canManageSources} capabilities={capabilitiesQuery.data?.documents} />
          )}
        </div>
      </div>
    </div>
  )
}
