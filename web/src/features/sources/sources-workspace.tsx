import { Permission } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { FileText, GitPullRequest, Lock } from "lucide-react"
import { useApiQuery, useViewer } from "@/api/hooks"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useShell } from "@/features/shell/workbench-layout"
import { DocumentsPanel } from "@/features/sources/documents-panel"
import { RepositoriesPanel } from "@/features/sources/repositories-panel"
import type { RepositoryDrawerTarget } from "@/features/sources/repository-detail-drawer"
import { cn } from "@/lib/utils"

export type SourcesTab = "github" | "documents"

export function SourcesWorkspace({ activeTab = "github", linked = null }: { activeTab?: SourcesTab; linked?: RepositoryDrawerTarget | null }) {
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
    void navigate({ to: "/sources/$tab", params: { tab } })
  }
  const closeLink = () => {
    if (linked) void navigate({ to: "/sources/$tab", params: { tab: activeTab }, replace: true })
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
      <Tabs value={activeTab} onValueChange={next => setTab(next as SourcesTab)} className="flex flex-none items-center border-b border-hairline-subtle px-5">
        <TabsList aria-label="Data source categories">
          <TabsTrigger value="github">
            <GitPullRequest aria-hidden="true" className="size-4" />
            <span>GitHub pull requests</span>
            {repoCount !== undefined && (
              <span className={cn("text-xs font-normal tabular-nums", activeTab === "github" ? "text-purple/80" : "text-muted-foreground")}>{repoCount}</span>
            )}
          </TabsTrigger>

          <TabsTrigger value="documents">
            <FileText aria-hidden="true" className="size-4" />
            <span>Team documents</span>
            {docCount !== undefined && (
              <span className={cn("text-xs font-normal tabular-nums", activeTab === "documents" ? "text-purple/80" : "text-muted-foreground")}>{docCount}</span>
            )}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* Main scroll body */}
      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-6 py-6">
          {activeTab === "github" ? (
            <RepositoriesPanel canManageSources={canManageSources} capabilities={capabilitiesQuery.data?.github} linked={linked} onLinkClosed={closeLink} />
          ) : (
            <DocumentsPanel canManageSources={canManageSources} capabilities={capabilitiesQuery.data?.documents} />
          )}
        </div>
      </div>
    </div>
  )
}
