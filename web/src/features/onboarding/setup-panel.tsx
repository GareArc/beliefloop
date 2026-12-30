import { CompletionBlock, Permission, type ReadinessAction, SetupStepState, type WorkCounts } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { ArrowRight, BookOpen, Check, ChevronRight, Clock3, FileText, GitPullRequest, Info, Loader2, ShieldAlert } from "lucide-react"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Progress } from "@/components/ui/progress"
import {
  isActionableForCaller,
  PREREQUISITE_META,
  READINESS_BLOCKER_LABELS,
  READINESS_EXTRA_ACTION_LABELS,
  readinessSummaryCounts,
} from "@/features/onboarding/readiness-helpers"
import { SettingsGroup } from "@/features/settings/settings-shared"
import { ACTION_BY_LABELS, NEXT_ACTION_LABELS, routeForOperation } from "@/features/shell/status-translations"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const STEP_STATE_LABEL: Record<SetupStepState, string> = {
  open: "Not started",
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

function readinessActionLabel(code: ReadinessAction["code"]): string {
  if (code in READINESS_EXTRA_ACTION_LABELS) {
    return READINESS_EXTRA_ACTION_LABELS[code as keyof typeof READINESS_EXTRA_ACTION_LABELS]
  }
  return NEXT_ACTION_LABELS[code as keyof typeof NEXT_ACTION_LABELS]
}

export function SetupPanel({ menuButton, statusIndicator }: { menuButton?: React.ReactNode; statusIndicator?: React.ReactNode }) {
  const { session, nameOf } = useViewer()
  const readinessQuery = useApiQuery("getReadiness")
  const setupQuery = useApiQuery("getSetup")
  const completeSetup = useApiMutation("completeSetup")
  const acknowledgeWelcome = useApiMutation("acknowledgeOnboarding")
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  const canManageSources = session?.permissions.includes(Permission.ManageSources) ?? false
  const canManageWorkspace = session?.permissions.includes(Permission.ManageWorkspace) ?? false
  const setup = setupQuery.data
  const readiness = readinessQuery.data

  const handleComplete = () => {
    completeSetup.mutate(
      { body: {} },
      {
        onSuccess: () => showToast("Workspace setup marked as completed"),
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleAcknowledgeWelcome = () => {
    acknowledgeWelcome.mutate(
      { body: {} },
      {
        onSuccess: () => showToast("Personal welcome acknowledged"),
        onError: error => showErrorToast(error),
      },
    )
  }

  const doneCount = setup
    ? (["guidance", "repository", "ingestion", "knowledge"] as const).filter(key => setup.steps[key].state === SetupStepState.Done).length
    : 0
  const readinessCounts = readiness ? readinessSummaryCounts(readiness) : null
  const blockedPrereqs = (readiness?.prerequisites ?? []).filter(item => item.state === SetupStepState.Blocked)

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Workspace setup</h1>
        {setup?.completedAt && (
          <span className="ml-1 inline-flex items-center gap-1.5 text-xs text-secondary-text">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-green" />
            <span>Completed</span>
          </span>
        )}
        <div className="flex-1" />
        {canManageWorkspace && (
          <Button variant="outline" size="sm" asChild>
            <Link to="/settings/$section" params={{ section: "models" }}>
              <span>Settings</span>
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          </Button>
        )}
        {statusIndicator}
      </header>

      <div className="bl-scroll flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6 pb-16">
          <ApiErrorBanner
            error={readinessQuery.error ?? setupQuery.error}
            onRetry={() => {
              void readinessQuery.refetch()
              void setupQuery.refetch()
            }}
          />

          {(setupQuery.isLoading || readinessQuery.isLoading) && !setup && !readiness && (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>Checking workspace readiness…</span>
            </div>
          )}

          {/* Urgent configuration blockers surfaced at the top when present */}
          {blockedPrereqs.length > 0 && (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_45%,var(--background))] px-4 py-3 text-xs"
            >
              <p className="font-semibold text-foreground">Action needed before processing can run</p>
              {blockedPrereqs.map(item => {
                const meta = PREREQUISITE_META[item.id]
                const route = routeForOperation(item.action?.operation ?? null)
                const canAct = isActionableForCaller(item.action)
                const canNavigate =
                  canAct && route !== null && (route.to === "/sources" ? canManageSources : route.to === "/settings/$section" ? canManageWorkspace : true)
                return (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-secondary-text">
                      <strong className="font-medium text-foreground">{meta.title}:</strong>{" "}
                      {item.blocker ? READINESS_BLOCKER_LABELS[item.blocker] : meta.description}
                    </span>
                    {item.action && canNavigate && route ? (
                      <Link {...route} className="inline-flex items-center gap-1 font-medium text-purple hover:underline">
                        <span>{readinessActionLabel(item.action.code)}</span>
                        <ArrowRight aria-hidden="true" className="size-3" />
                      </Link>
                    ) : item.action ? (
                      <span className="text-muted-foreground">
                        {ACTION_BY_LABELS[item.action.by]}: {readinessActionLabel(item.action.code)}
                      </span>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          {/* Primary flow: Onboarding steps + attached 4-step progress bar + completion footer */}
          {setup && (
            <SettingsGroup title="Onboarding steps">
              <div className="flex flex-col gap-2 border-b border-hairline-subtle bg-inset/70 px-4 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">Progress</span>
                  <span className="text-xs font-medium tabular-nums text-secondary-text">{doneCount} / 4 done</span>
                </div>
                <Progress value={doneCount} max={4} segments={4} label="Workspace setup progress" valueText={`${doneCount} of 4 steps done`} />
              </div>

              <div className="divide-y divide-hairline-subtle">
                <SetupStepRow
                  index={1}
                  icon={FileText}
                  title="Team guidance document"
                  recommended
                  state={setup.steps.guidance.state}
                  summary={
                    setup.steps.guidance.guidanceDocuments > 0
                      ? `${setup.steps.guidance.guidanceDocuments} guidance · ${setup.steps.guidance.documents} total`
                      : setup.steps.guidance.documents > 0
                        ? `${setup.steps.guidance.documents} uploaded, none marked as guidance yet`
                        : "Optional baseline document stating agreed team rules"
                  }
                  needs={setup.steps.guidance.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />

                <SetupStepRow
                  index={2}
                  icon={GitPullRequest}
                  title="GitHub repository"
                  state={setup.steps.repository.state}
                  summary={
                    setup.steps.repository.connected > 0
                      ? `${setup.steps.repository.connected} readable (${setup.steps.repository.repositories} active)`
                      : setup.steps.repository.repositories > 0
                        ? `${setup.steps.repository.repositories} added, none enabled and readable`
                        : "Optional if using documents only"
                  }
                  needs={setup.steps.repository.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />

                <SetupStepRow
                  index={3}
                  icon={Clock3}
                  title="Initial reading"
                  state={setup.steps.ingestion.state}
                  summary={`Documents: ${summarizeWork(setup.steps.ingestion.documents)} · Pull requests: ${summarizeWork(setup.steps.ingestion.pullRequests)}`}
                  needs={setup.steps.ingestion.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />

                <SetupStepRow
                  index={4}
                  icon={BookOpen}
                  title="First Beliefs"
                  state={setup.steps.knowledge.state}
                  summary={
                    setup.steps.knowledge.activeBeliefs > 0 || setup.steps.knowledge.retiredBeliefs > 0
                      ? `${setup.steps.knowledge.activeBeliefs} active · ${setup.steps.knowledge.retiredBeliefs} retired`
                      : "Appears automatically once submitted sources finish reading"
                  }
                  needs={setup.steps.knowledge.needs}
                  canManageSources={canManageSources}
                  canManageWorkspace={canManageWorkspace}
                />
              </div>

              <div className="flex flex-col gap-2.5 border-t border-hairline-subtle bg-inset/45 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    {setup.completedAt ? (
                      <>
                        <p className="text-sm font-medium text-foreground">
                          Setup completed{setup.completedBy ? ` by ${nameOf(setup.completedBy)}` : ""}{" "}
                          <RelativeTime value={setup.completedAt} className="font-normal text-muted-foreground" />
                        </p>
                        {setup.outstanding.length > 0 && <p className="text-xs text-muted-foreground">Optional remaining: {setup.outstanding.join(", ")}</p>}
                      </>
                    ) : (
                      <>
                        <p className="text-sm font-medium text-foreground">Complete shared workspace setup</p>
                        <p className="text-xs text-muted-foreground">
                          {setup.completionBlock === CompletionBlock.NotAdmin
                            ? "Only a workspace Admin can mark setup completed."
                            : setup.completionBlock === CompletionBlock.NoInput
                              ? "Add at least one document, connected repository, or existing Belief first."
                              : "Ready to complete; ingestion continues in the background."}
                        </p>
                      </>
                    )}
                  </div>

                  {!setup.completedAt && (
                    <Button size="sm" disabled={!setup.canComplete || completeSetup.isPending} onClick={handleComplete}>
                      {completeSetup.isPending ? "Saving…" : "Complete setup"}
                      {!completeSetup.isPending && <ArrowRight aria-hidden="true" className="size-3.5" />}
                    </Button>
                  )}
                </div>

                <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                  <span>Completing setup only records initial onboarding and does not judge whether workspace knowledge is complete or verified.</span>
                </p>
              </div>
            </SettingsGroup>
          )}

          {/* Secondary diagnostics: Collapsible Configuration check (`getReadiness`), auto-open when not ready */}
          {readiness && readinessCounts && (
            <Collapsible defaultOpen={!readiness.isReady} className="border-t border-hairline-subtle pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-foreground transition-colors hover:text-purple focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
                  >
                    <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground transition-transform duration-150" />
                    <span>Configuration check</span>
                  </button>
                </CollapsibleTrigger>
                <span className={cn("inline-flex items-center gap-1.5 text-xs", readiness.isReady ? "text-secondary-text" : "font-medium text-warning")}>
                  <span aria-hidden="true" className={cn("size-1.5 rounded-full", readiness.isReady ? "bg-green" : "bg-warning")} />
                  <span>
                    {readinessCounts.requiredDone}/{readinessCounts.requiredTotal} required ready
                  </span>
                </span>
              </div>

              <CollapsibleContent className="pt-4">
                <SettingsGroup title="Prerequisites">
                  <div className="border-b border-hairline-subtle bg-inset/70 px-4 py-2 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                    Checks
                  </div>
                  <div className="divide-y divide-hairline-subtle">
                    {readiness.prerequisites.map(item => {
                      const meta = PREREQUISITE_META[item.id]
                      const isDone = item.state === SetupStepState.Done
                      const isBlocked = item.state === SetupStepState.Blocked
                      const isRunning = item.state === SetupStepState.InProgress
                      const route = routeForOperation(item.action?.operation ?? null)
                      const canAct = isActionableForCaller(item.action)
                      const canNavigate =
                        canAct && route !== null && (route.to === "/sources" ? canManageSources : route.to === "/settings/$section" ? canManageWorkspace : true)

                      return (
                        <div key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-xs">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "flex size-5 flex-none items-center justify-center rounded-full",
                              isDone ? "text-green" : isBlocked ? "text-warning" : isRunning ? "text-purple" : "text-muted-foreground",
                            )}
                          >
                            {isDone ? (
                              <Check className="size-3.5" />
                            ) : isRunning ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : isBlocked ? (
                              <ShieldAlert className="size-3.5" />
                            ) : (
                              <Clock3 className="size-3.5" />
                            )}
                          </span>

                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <strong className="text-sm font-medium text-foreground">{meta.title}</strong>
                              {item.requirement === "optional" && <span className="text-[11px] text-muted-foreground">optional</span>}
                              {!isDone && (
                                <span
                                  className={cn("text-[11px]", isBlocked ? "font-medium text-warning" : isRunning ? "text-purple" : "text-muted-foreground")}
                                >
                                  · {STEP_STATE_LABEL[item.state]}
                                </span>
                              )}
                            </div>
                            {!isDone && (
                              <p className="leading-relaxed text-muted-foreground">
                                {item.blocker ? READINESS_BLOCKER_LABELS[item.blocker] : meta.description}
                              </p>
                            )}
                          </div>

                          {item.action && (
                            <div className="flex flex-none items-center">
                              {canNavigate && route ? (
                                <Button size="sm" variant="outline" asChild>
                                  <Link {...route}>
                                    <span>{readinessActionLabel(item.action.code)}</span>
                                    <ArrowRight aria-hidden="true" className="size-3.5" />
                                  </Link>
                                </Button>
                              ) : canAct && item.action.operation === "completeSetup" ? (
                                <Button size="sm" variant="outline" disabled={completeSetup.isPending} onClick={handleComplete}>
                                  {readinessActionLabel(item.action.code)}
                                </Button>
                              ) : canAct && item.action.operation === "acknowledgeOnboarding" ? (
                                <Button size="sm" variant="outline" disabled={acknowledgeWelcome.isPending} onClick={handleAcknowledgeWelcome}>
                                  {readinessActionLabel(item.action.code)}
                                </Button>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">
                                  <strong className="font-medium text-secondary-text">{ACTION_BY_LABELS[item.action.by]}:</strong>{" "}
                                  {readinessActionLabel(item.action.code)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </SettingsGroup>
              </CollapsibleContent>
            </Collapsible>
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
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 flex size-5 flex-none items-center justify-center text-xs font-semibold tabular-nums",
            isDone ? "text-green" : isBlocked ? "text-warning" : isRunning ? "text-purple" : "text-muted-foreground",
          )}
        >
          {isDone ? (
            <Check className="size-3.5" />
          ) : isRunning ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : isBlocked ? (
            <ShieldAlert className="size-3.5" />
          ) : (
            `${index}.`
          )}
        </span>

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Icon className="size-3.5 text-muted-foreground" />
            <strong className="text-sm font-medium text-foreground">{title}</strong>
            {recommended && <span className="text-[11px] text-purple">recommended · optional</span>}
            {state !== SetupStepState.Open && (
              <span
                className={cn(
                  "ml-auto text-xs",
                  isDone ? "text-green" : isBlocked ? "font-medium text-warning" : isRunning ? "text-purple" : "text-muted-foreground",
                )}
              >
                {STEP_STATE_LABEL[state]}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{summary}</p>
        </div>
      </div>

      {needs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pl-8">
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
              <span key={key} className="text-xs text-muted-foreground">
                <strong className="font-medium text-secondary-text">{ACTION_BY_LABELS[need.by]}:</strong> {label}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
