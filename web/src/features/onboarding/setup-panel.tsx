import { CompletionBlock, Permission, SetupStepState, type WorkCounts } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { ArrowRight, BookOpen, Check, Clock3, Compass, FileText, GitPullRequest, Info, Loader2, ShieldAlert } from "lucide-react"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ACTION_BY_LABELS, NEXT_ACTION_LABELS, routeForOperation } from "@/features/shell/status-translations"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const STEP_STATE_LABEL: Record<SetupStepState, string> = {
  open: "Open",
  in_progress: "In progress",
  blocked: "Action needed",
  done: "Done",
}

function summarizeWork(counts: WorkCounts): string {
  const parts: string[] = []
  if (counts.running > 0) parts.push(`${counts.running} running`)
  if (counts.waiting > 0) parts.push(`${counts.waiting} waiting`)
  if (counts.admitted > 0) parts.push(`${counts.admitted} recorded`)
  if (counts.empty > 0) parts.push(`${counts.empty} no beliefs`)
  if (counts.failed > 0) parts.push(`${counts.failed} failed`)
  return parts.length > 0 ? parts.join(" · ") : "None yet"
}

export function SetupPanel({ menuButton }: { menuButton?: React.ReactNode }) {
  const { session, nameOf } = useViewer()
  const setupQuery = useApiQuery("getSetup")
  const completeSetup = useApiMutation("completeSetup")
  const showToast = useUiStore(state => state.showToast)

  const canManageSources = session?.permissions.includes(Permission.ManageSources) ?? false
  const canManageWorkspace = session?.permissions.includes(Permission.ManageWorkspace) ?? false
  const setup = setupQuery.data

  const handleComplete = () => {
    completeSetup.mutate(
      { body: {} },
      {
        onSuccess: () => showToast("Workspace setup marked as completed"),
      },
    )
  }

  const doneCount = setup
    ? (["guidance", "repository", "ingestion", "knowledge"] as const).filter(key => setup.steps[key].state === SetupStepState.Done).length
    : 0

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex min-h-[var(--bar)] flex-none items-center gap-2.5 border-b border-hairline-subtle px-6 py-2">
        {menuButton}
        <Compass aria-hidden="true" className="size-4 text-purple" />
        <h1 className="text-base font-semibold tracking-[-0.015em] text-foreground">Workspace setup</h1>
        {setup?.completedAt && (
          <Badge variant="success" className="ml-2">
            Completed
          </Badge>
        )}
      </header>

      <div className="bl-scroll flex-1 overflow-y-auto px-[var(--pad)] py-8 pb-14">
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6">
          <div className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-[clamp(1.25rem,1.6vw,1.45rem)] font-semibold tracking-[-0.02em] text-foreground">
                Set up {session?.workspace.name ?? "your workspace"}
              </h2>
              <p className="text-sm leading-relaxed text-secondary-text">
                Start with a team guidance document if you have one, or skip straight to a GitHub repository. Only one input is needed to finish setup; other
                members can already use the workspace.
              </p>
            </div>

            {setup && (
              <div className="flex items-center gap-3">
                <Progress value={doneCount} max={4} segments={4} label="Workspace setup progress" valueText={`${doneCount} of 4 steps done`} />
                <span className="text-xs tabular-nums text-muted-foreground">{doneCount} / 4 steps done</span>
              </div>
            )}
          </div>

          <ApiErrorBanner error={setupQuery.error ?? completeSetup.error} onRetry={() => void setupQuery.refetch()} />

          {setupQuery.isLoading && !setup && (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>Loading setup status…</span>
            </div>
          )}

          {setup && (
            <>
              <div className="overflow-hidden rounded-[10px] border border-hairline bg-background divide-y divide-hairline-subtle">
                {/* Step 1: Guidance */}
                <SetupStepRow
                  index={1}
                  icon={FileText}
                  title="Team guidance document"
                  recommended
                  state={setup.steps.guidance.state}
                  summary={
                    setup.steps.guidance.guidanceDocuments > 0
                      ? `${setup.steps.guidance.guidanceDocuments} guidance ${setup.steps.guidance.guidanceDocuments === 1 ? "document" : "documents"} · ${setup.steps.guidance.documents} total.`
                      : setup.steps.guidance.documents > 0
                        ? `${setup.steps.guidance.documents} ${setup.steps.guidance.documents === 1 ? "document" : "documents"} uploaded, none marked as guidance yet. Recommended for stronger comparisons, or skip for now.`
                        : "A document stating agreed team rules gives later findings a baseline to compare against. Recommended, and optional—you can skip and add one later."
                  }
                  needs={setup.steps.guidance.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />

                {/* Step 2: Repository */}
                <SetupStepRow
                  index={2}
                  icon={GitPullRequest}
                  title="GitHub repository"
                  state={setup.steps.repository.state}
                  summary={
                    setup.steps.repository.connected > 0
                      ? `${setup.steps.repository.connected} connected and readable (${setup.steps.repository.repositories} active).`
                      : setup.steps.repository.repositories > 0
                        ? `${setup.steps.repository.repositories} repository added, none currently enabled and readable.`
                        : "Connect a GitHub repository to collect merged pull requests on the default branch."
                  }
                  needs={setup.steps.repository.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />

                {/* Step 3: Ingestion */}
                <SetupStepRow
                  index={3}
                  icon={Clock3}
                  title="Initial ingestion"
                  state={setup.steps.ingestion.state}
                  summary={`Documents: ${summarizeWork(setup.steps.ingestion.documents)} · Pull requests: ${summarizeWork(setup.steps.ingestion.pullRequests)}`}
                  needs={setup.steps.ingestion.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />

                {/* Step 4: Knowledge */}
                <SetupStepRow
                  index={4}
                  icon={BookOpen}
                  title="First Beliefs"
                  state={setup.steps.knowledge.state}
                  summary={
                    setup.steps.knowledge.activeBeliefs > 0 || setup.steps.knowledge.retiredBeliefs > 0
                      ? `${setup.steps.knowledge.activeBeliefs} active ${setup.steps.knowledge.activeBeliefs === 1 ? "Belief" : "Beliefs"}, ${setup.steps.knowledge.retiredBeliefs} retired.`
                      : "Beliefs appear automatically once submitted documents or pull requests are read."
                  }
                  needs={setup.steps.knowledge.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />
              </div>

              {/* Completion section */}
              <div className="flex flex-col gap-3 rounded-[10px] border border-hairline bg-inset p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    {setup.completedAt ? (
                      <>
                        <p className="text-sm font-medium text-foreground">
                          Setup completed{setup.completedBy ? ` by ${nameOf(setup.completedBy)}` : ""}{" "}
                          <RelativeTime value={setup.completedAt} className="text-muted-foreground font-normal" />
                        </p>
                        {setup.outstanding.length > 0 && (
                          <p className="text-xs text-muted-foreground">
                            Remaining optional steps: {setup.outstanding.join(", ")}. You can return to Data sources at any time.
                          </p>
                        )}
                      </>
                    ) : (
                      <>
                        <p className="text-sm font-medium text-foreground">Finish shared workspace setup</p>
                        <p className="text-xs text-muted-foreground">
                          {setup.completionBlock === CompletionBlock.NotAdmin
                            ? "Only a workspace Admin can mark shared setup as completed."
                            : setup.completionBlock === CompletionBlock.NoInput
                              ? "Add at least one document, a connected repository, or an existing Belief to enable completion."
                              : "No step is required to finish first—you can complete setup now and continue ingesting in the background."}
                        </p>
                      </>
                    )}
                  </div>

                  {!setup.completedAt && (
                    <Button disabled={!setup.canComplete || completeSetup.isPending} onClick={handleComplete}>
                      {completeSetup.isPending ? "Saving…" : "Complete workspace setup"}
                      {!completeSetup.isPending && <ArrowRight aria-hidden="true" className="size-4" />}
                    </Button>
                  )}
                </div>

                <p className="flex items-start gap-2 border-t border-hairline-subtle pt-2.5 text-xs leading-relaxed text-muted-foreground">
                  <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                  <span>
                    Completing setup only records that an Admin finished initial onboarding. It is not a judgment that workspace knowledge is complete or
                    verified.
                  </span>
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function SetupStepRow({
  index,
  icon: Icon,
  title,
  recommended = false,
  state,
  summary,
  needs,
  canManageSources,
  canManageWorkspace,
}: {
  index: number
  icon: React.ComponentType<{ className?: string }>
  title: string
  recommended?: boolean
  state: SetupStepState
  summary: string
  needs: Array<{ code: keyof typeof NEXT_ACTION_LABELS; by: keyof typeof ACTION_BY_LABELS; operation: string | null }>
  canManageSources: boolean
  canManageWorkspace: boolean
}) {
  const isDone = state === SetupStepState.Done
  const isBlocked = state === SetupStepState.Blocked
  const isRunning = state === SetupStepState.InProgress

  return (
    <div className={cn("flex flex-col gap-3 px-4.5 py-4", isBlocked && "bg-[color-mix(in_srgb,var(--difference-soft)_32%,var(--background))]")}>
      <div className="flex items-start gap-3.5">
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 flex size-6 flex-none items-center justify-center rounded-full text-xs font-semibold tabular-nums",
            isDone
              ? "bg-match-soft text-green"
              : isBlocked
                ? "bg-difference-soft text-warning"
                : isRunning
                  ? "bg-selected text-purple"
                  : "border border-hairline bg-inset text-secondary-text",
          )}
        >
          {isDone ? (
            <Check className="size-3.5" />
          ) : isRunning ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : isBlocked ? (
            <ShieldAlert className="size-3.5" />
          ) : (
            index
          )}
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Icon className="size-4 text-muted-foreground" />
            <strong className="text-sm font-semibold text-foreground">{title}</strong>
            {recommended && <span className="text-xs font-medium text-purple">Recommended · optional</span>}
            <Badge variant={isDone ? "success" : isBlocked ? "warning" : isRunning ? "purple" : "neutral"} className="ml-auto">
              {STEP_STATE_LABEL[state]}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{summary}</p>
        </div>
      </div>

      {needs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pl-9.5">
          {needs.map((need, idx) => {
            const route = routeForOperation(need.operation)
            const canFollow = route?.to === "/sources" ? canManageSources : route?.to === "/settings/$section" ? canManageWorkspace : Boolean(route)
            const label = NEXT_ACTION_LABELS[need.code]
            const key = `${need.code}:${need.by}:${need.operation ?? ""}`
            return canFollow && route ? (
              <Button key={key} size="sm" variant={idx === 0 ? "outline" : "ghost"} asChild>
                <Link {...route}>
                  {label}
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Link>
              </Button>
            ) : (
              <span key={key} className="inline-flex items-center gap-1.5 rounded-[6px] bg-inset px-2.5 py-1 text-xs text-secondary-text">
                <span className="font-medium text-foreground">{ACTION_BY_LABELS[need.by]}:</span>
                <span>{label}</span>
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
