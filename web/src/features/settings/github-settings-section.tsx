import { ApiErrorCode, GitHubAnswerReason, type GitHubReach, GitHubTokenOutcome, type GitHubTokenTest } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { AlertCircle, AlertTriangle, ArrowRight, CheckCircle2, ExternalLink, Loader2, RefreshCw, Search, Trash2 } from "lucide-react"
import { useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { classifyDiscoveredRepo, GITHUB_OUTCOME_TONE } from "@/features/settings/settings-helpers"
import { ConflictNotice, ReadOnlyEncryptionBanner, SecretStateBadge, SettingsGroup } from "@/features/settings/settings-shared"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const REACH_LABELS: Record<GitHubReach, string> = {
  public_only: "Public repos only",
  public_and_private: "Public & private repos",
  unknown: "Repository access unknown",
}

export function GitHubSettingsSection() {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const settingsQuery = useApiQuery("getGitHubSettings")
  const connectionQuery = useApiQuery("getGitHubConnection")
  const [repoPage, setRepoPage] = useState(1)
  const [repoSearch, setRepoSearch] = useState("")
  const reposQuery = useApiQuery("discoverRepositories", { query: { page: repoPage, limit: 20 } })

  const updateGitHub = useApiMutation("updateGitHubSettings")
  const testGitHub = useApiMutation("testGitHubSettings")

  const [tokenInput, setTokenInput] = useState("")
  const [testResult, setTestResult] = useState<GitHubTokenTest | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [conflictChanges, setConflictChanges] = useState<string[]>([])

  const settings = settingsQuery.data

  if (settingsQuery.isLoading && !settings) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>Loading GitHub settings…</span>
      </div>
    )
  }

  if (!settings) {
    return <ApiErrorBanner error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />
  }

  const readOnly = !settings.canChange
  const hasStoredToken = settings.token.isSet || !settings.token.isReadable

  const handleConflict = async () => {
    const refreshed = await settingsQuery.refetch()
    const next = refreshed.data
    if (next) {
      setConflictChanges([`Another Admin updated GitHub settings (token is now ${next.token.isSet ? "stored" : "not set"}).`])
    } else {
      setConflictChanges(["Another Admin updated GitHub settings. Latest values loaded."])
    }
  }

  const handleTest = () => {
    const proposed = tokenInput.trim()
    testGitHub.mutate(
      { body: proposed ? { token: proposed } : {} },
      {
        onSuccess: result => setTestResult(result),
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleSave = () => {
    const value = tokenInput.trim()
    if (!value) return
    setConflictChanges([])
    updateGitHub.mutate(
      {
        body: {
          expectedVersion: settings.version,
          token: { action: "replace", value },
        },
      },
      {
        onSuccess: () => {
          setTokenInput("")
          setRepoPage(1)
          showToast("GitHub access token saved")
        },
        onError: error => {
          if (hasCode(error, ApiErrorCode.Conflict)) {
            void handleConflict()
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const handleConfirmClear = () => {
    setConflictChanges([])
    updateGitHub.mutate(
      {
        body: {
          expectedVersion: settings.version,
          token: { action: "clear" },
        },
      },
      {
        onSuccess: () => {
          setClearOpen(false)
          setTokenInput("")
          setTestResult(null)
          setRepoPage(1)
          showToast("GitHub access token cleared")
        },
        onError: error => {
          setClearOpen(false)
          if (hasCode(error, ApiErrorCode.Conflict)) {
            void handleConflict()
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const connection = connectionQuery.data
  const repos = reposQuery.data
  const trimmedSearch = repoSearch.trim().toLowerCase()
  const filteredRepos = (repos?.items ?? []).filter(item => (trimmedSearch ? item.repository.toLowerCase().includes(trimmedSearch) : true))

  return (
    <div className="flex flex-col gap-6">
      {readOnly && <ReadOnlyEncryptionBanner canClear />}

      <ConflictNotice changes={conflictChanges} onDismiss={() => setConflictChanges([])} />

      {/* Group 1: Access token */}
      <SettingsGroup title="Access token">
        <div className="flex flex-col gap-3.5 p-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="github-token-input" className="text-xs font-medium text-secondary-text">
                {settings.token.isSet ? "Replace token" : "Personal access token"}
              </label>
              <SecretStateBadge state={settings.token} />
            </div>
            <Input
              id="github-token-input"
              type="password"
              autoComplete="new-password"
              placeholder={readOnly ? "Read-only (secret encryption not enabled)" : "ghp_… or github_pat_…"}
              value={tokenInput}
              onChange={event => {
                setTokenInput(event.target.value)
                setTestResult(null)
              }}
              disabled={readOnly || updateGitHub.isPending}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {hasStoredToken && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:bg-red-bg/50 hover:text-destructive"
                  disabled={updateGitHub.isPending}
                  onClick={() => setClearOpen(true)}
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                  <span>Clear token</span>
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={testGitHub.isPending || (!tokenInput.trim() && !(settings.token.isSet && settings.token.isReadable))}
                onClick={handleTest}
              >
                {testGitHub.isPending ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
                <span>{tokenInput.trim() ? "Test typed token" : "Test stored token"}</span>
              </Button>

              {!readOnly && (
                <Button type="button" size="sm" disabled={!tokenInput.trim() || updateGitHub.isPending} onClick={handleSave}>
                  {updateGitHub.isPending ? "Saving…" : "Save"}
                </Button>
              )}
            </div>
          </div>

          {testResult && <GitHubTestCard result={testResult} />}
        </div>
      </SettingsGroup>

      {/* Group 2: Accessible repositories — MembersWorkspace-style table panel */}
      <SettingsGroup
        title="Accessible repositories"
        action={
          <Button variant="outline" size="sm" asChild>
            <Link to="/sources/$tab" params={{ tab: "github" }}>
              <span>Data sources</span>
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          </Button>
        }
      >
        {reposQuery.isLoading && !repos ? (
          <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            <span>Checking visible repositories…</span>
          </div>
        ) : repos && repos.reason !== GitHubAnswerReason.Available ? (
          <div className="p-4">
            <p className="text-xs leading-relaxed text-secondary-text">
              {repos.meaning}
              {repos.retryAt && (
                <>
                  {" "}
                  Retry <RelativeTime value={repos.retryAt} />.
                </>
              )}
            </p>
          </div>
        ) : repos ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-subtle bg-inset/55 px-4 py-2 text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
                {connection?.account ? (
                  <>
                    <a
                      href={connection.account.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono font-medium text-foreground hover:text-purple hover:underline"
                    >
                      <span>@{connection.account.login}</span>
                      <ExternalLink aria-hidden="true" className="size-3" />
                    </a>
                    {connection.reach && (
                      <>
                        <span aria-hidden="true" className="opacity-55">
                          ·
                        </span>
                        <span>{REACH_LABELS[connection.reach]}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span>Connected account</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 border-b border-hairline-subtle px-3 py-2">
              <label className="relative flex min-h-8 flex-1 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
                <Search aria-hidden="true" className="size-3.5 flex-none" />
                <span className="sr-only">Filter repositories</span>
                <input
                  type="search"
                  placeholder="Filter repositories…"
                  value={repoSearch}
                  onChange={event => setRepoSearch(event.target.value)}
                  className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8"
                disabled={connectionQuery.isFetching || reposQuery.isFetching}
                onClick={() => {
                  void connectionQuery.refetch()
                  void reposQuery.refetch()
                }}
              >
                <RefreshCw aria-hidden="true" className={cn("size-3.5", (connectionQuery.isFetching || reposQuery.isFetching) && "animate-spin")} />
              </Button>
            </div>

            {filteredRepos.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">No matching repositories on this page.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline-subtle bg-inset/70 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                      <th scope="col" className="py-2 pr-3 pl-4">
                        Repository
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Branch
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Visibility
                      </th>
                      <th scope="col" className="py-2 pr-4 pl-2.5 text-right">
                        Workspace
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRepos.map(repo => {
                      const status = classifyDiscoveredRepo(repo)
                      return (
                        <tr key={repo.repository} className="border-b border-hairline-subtle transition-colors last:border-b-0 hover:bg-hover/55">
                          <td className="py-2.5 pr-3 pl-4 font-mono text-foreground">
                            <span>{repo.repository}</span>
                            {repo.isArchivedOnGitHub && <span className="ml-2 font-sans text-[11px] text-warning">archived</span>}
                          </td>
                          <td className="px-2.5 py-2.5 font-mono text-muted-foreground">{repo.defaultBranch}</td>
                          <td className="px-2.5 py-2.5 text-muted-foreground">{repo.visibility}</td>
                          <td className="py-2.5 pr-4 pl-2.5 text-right whitespace-nowrap">
                            {status === "not_imported" ? (
                              <span className="inline-flex items-center gap-1.5 text-purple">
                                <span aria-hidden="true" className="size-1.5 rounded-full bg-purple" />
                                <span>Accessible · Not imported</span>
                              </span>
                            ) : status === "active" ? (
                              <span className="inline-flex items-center gap-1.5 text-secondary-text">
                                <span aria-hidden="true" className="size-1.5 rounded-full bg-green" />
                                <span>Imported</span>
                              </span>
                            ) : status === "disabled" ? (
                              <span className="text-muted-foreground">Paused</span>
                            ) : (
                              <span className="text-warning">Archived</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {(repoPage > 1 || repos.hasNext) && (
              <div className="flex items-center justify-between border-t border-hairline-subtle bg-inset/40 px-4 py-2 text-xs text-muted-foreground">
                <span>Page {repos.page}</span>
                <div className="flex items-center gap-1.5">
                  <Button type="button" variant="outline" size="sm" disabled={repoPage <= 1} onClick={() => setRepoPage(p => Math.max(1, p - 1))}>
                    Previous
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={!repos.hasNext} onClick={() => setRepoPage(p => p + 1)}>
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        ) : null}
      </SettingsGroup>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="Clear GitHub access token?"
        description="The stored GitHub token will be removed immediately. Private repositories will no longer be readable until a new token is saved, and public repositories will use GitHub's lower unauthenticated rate limit."
        confirmLabel={updateGitHub.isPending ? "Clearing…" : "Clear token"}
        destructive
        pending={updateGitHub.isPending}
        onConfirm={handleConfirmClear}
      />
    </div>
  )
}

function GitHubTestCard({ result }: { result: GitHubTokenTest }) {
  const tone = GITHUB_OUTCOME_TONE[result.outcome]
  const isAccepted = result.outcome === GitHubTokenOutcome.Accepted
  const isRefused = result.outcome === GitHubTokenOutcome.Refused

  return (
    <div
      role="status"
      data-outcome={result.outcome}
      className={cn(
        "flex flex-col gap-1 rounded-[8px] px-3 py-2 text-xs",
        tone === "success"
          ? "bg-[color-mix(in_srgb,var(--match-soft)_55%,var(--background))]"
          : tone === "danger"
            ? "bg-[color-mix(in_srgb,var(--red-bg)_50%,var(--background))]"
            : "bg-inset/75",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        {isAccepted ? (
          <CheckCircle2 aria-hidden="true" className="size-3.5 flex-none text-green" />
        ) : isRefused ? (
          <AlertCircle aria-hidden="true" className="size-3.5 flex-none text-destructive" />
        ) : (
          <AlertTriangle aria-hidden="true" className="size-3.5 flex-none text-warning" />
        )}
        <strong className="font-semibold text-foreground">{result.outcome.replace(/_/g, " ")}</strong>
        <RelativeTime value={result.testedAt} className="ml-auto text-muted-foreground" />
      </div>
      <p className="leading-relaxed text-secondary-text">{result.meaning}</p>
      {result.rateLimit && (
        <p className="text-[11px] text-muted-foreground tabular-nums">
          Rate limit: {result.rateLimit.remaining} / {result.rateLimit.limit} remaining · resets <RelativeTime value={result.rateLimit.resetsAt} />
        </p>
      )}
    </div>
  )
}
