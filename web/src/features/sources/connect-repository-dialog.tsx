import { GitHubAnswerReason, type RepositoryInspection, type RepositoryView } from "@beliefloop/contracts/http"
import { Loader2, Plus, Search, ShieldCheck, TriangleAlert } from "lucide-react"
import { type FormEvent, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { ErrorText, Field, Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { classifyDiscoveredRepo } from "@/features/settings/settings-helpers"
import { formatSyncInterval, splitRepository } from "@/features/sources/intake-helpers"
import { CostNote, HistoryFields, ScopeReview } from "@/features/sources/scope-fields"
import { DEFAULT_SCOPE, describeScope, periodOf } from "@/features/sources/source-scope"
import { useUiStore } from "@/store/ui"

const REPO_NAME_PATTERN = /^[\w.-]+\/[\w.-]+$/
// GitHub gave no answer about this repository. It can be connected, and is checked again when it is read.
const NOT_VERIFIED: ReadonlySet<string> = new Set([GitHubAnswerReason.RateLimited, GitHubAnswerReason.NoAnswer])
// One whose pull requests were only taken in by hand, or once, can still be followed.
const canFollow = (subscription: RepositoryInspection["subscription"]) =>
  subscription !== null && subscription.archivedAt === null && subscription.enabled && !subscription.continuousSync
const CONNECTED_LABELS = { active: "Connected", disabled: "Connected, disabled", archived: "Archived here" } as const

function ChooseRepository({ onChoose }: { onChoose: (repository: string) => void }) {
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState("")
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const visible = useApiQuery("discoverRepositories", { query: { page, limit: 20 } }, { poll: false, keepPrevious: true })
  const answer = visible.data
  const items = (answer?.items ?? []).filter(({ repository }) => repository.toLowerCase().includes(filter.trim().toLowerCase()))

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const typed = name
      .trim()
      .replace(/^https:\/\/github\.com\//i, "")
      .replace(/\/$/, "")
    if (!REPO_NAME_PATTERN.test(typed)) {
      setError("Use GitHub owner/name format (for example, acme/gateway).")
      return
    }
    onChoose(typed)
  }

  return (
    <ModalBody className="flex flex-col gap-5">
      <section aria-label="Repositories that the token can read" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-foreground">Choose a repository</h3>
        {visible.error ? (
          <ApiErrorBanner error={visible.error} onRetry={() => void visible.refetch()} />
        ) : !answer ? (
          <p className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            <span>Asking GitHub which repositories the token can read…</span>
          </p>
        ) : answer.reason !== GitHubAnswerReason.Available ? (
          <p className="rounded-[8px] bg-inset px-3 py-2 text-xs leading-relaxed text-secondary-text">{answer.meaning}</p>
        ) : (
          <>
            <label className="flex min-h-8 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
              <Search aria-hidden="true" className="size-3.5 flex-none" />
              <span className="sr-only">Filter this page</span>
              <input
                type="search"
                value={filter}
                onChange={event => setFilter(event.target.value)}
                placeholder="Filter this page…"
                className="w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
              />
            </label>
            <ul className="bl-scroll flex max-h-[240px] flex-col overflow-y-auto rounded-[8px] border border-hairline-subtle">
              {items.map(repo => {
                const status = classifyDiscoveredRepo(repo)
                return (
                  <li key={repo.repository} className="border-b border-hairline-subtle last:border-b-0">
                    <button
                      type="button"
                      disabled={status !== "not_imported" && !canFollow(repo.subscription)}
                      onClick={() => onChoose(repo.repository)}
                      className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-hover/55 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-foreground">{repo.repository}</span>
                      <span className="flex-none text-muted-foreground">
                        {canFollow(repo.subscription) ? "Not synced" : status === "not_imported" ? repo.visibility : CONNECTED_LABELS[status]}
                      </span>
                    </button>
                  </li>
                )
              })}
              {items.length === 0 && <li className="px-3 py-4 text-center text-xs text-muted-foreground">No repository on this page matches.</li>}
            </ul>
            {(page > 1 || answer.hasNext) && (
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Page {answer.page}</span>
                <span className="flex gap-1.5">
                  <Button type="button" size="sm" variant="outline" disabled={page <= 1 || visible.isFetching} onClick={() => setPage(page - 1)}>
                    Previous
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={!answer.hasNext || visible.isFetching} onClick={() => setPage(page + 1)}>
                    Next
                  </Button>
                </span>
              </div>
            )}
          </>
        )}
      </section>

      <form onSubmit={handleSubmit} className="flex flex-col gap-2 border-t border-hairline-subtle pt-4">
        <Field label="Or enter its name" htmlFor="connect-repository-name" hint="GitHub owner/name (for example, acme/gateway). A public one needs no token.">
          <div className="flex items-center gap-2">
            <Input
              id="connect-repository-name"
              value={name}
              onChange={event => {
                setName(event.target.value)
                setError(null)
              }}
              placeholder="owner/name"
              className="font-mono text-xs"
            />
            <Button type="submit" variant="outline" disabled={!name.trim()}>
              Continue
            </Button>
          </div>
        </Field>
        <ErrorText>{error}</ErrorText>
      </form>
    </ModalBody>
  )
}

function ConfirmScope({
  repository,
  syncEverySeconds,
  onBusyChange,
  onConnected,
  onCancel,
}: {
  repository: string
  syncEverySeconds?: number
  onBusyChange: (busy: boolean) => void
  onConnected: (repo: RepositoryView) => void
  onCancel: () => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const [now] = useState(() => Date.now())
  const [scope, setScope] = useState(DEFAULT_SCOPE)
  const [following, setFollowing] = useState(true)
  const inspection = useApiQuery("inspectRepository", { params: splitRepository(repository) }, { poll: false })
  const progress = useApiQuery("getIngestionProgress").data
  const connect = useApiMutation("addRepository")

  const found = inspection.data
  const isAccessible = found?.reason === GitHubAnswerReason.Available
  const isKnown = found !== undefined && canFollow(found.subscription)
  const isConnected = Boolean(found?.subscription) && !isKnown
  const { period, error } = periodOf(scope, now)
  const nothingChosen = !following && scope.choice === "future" ? "Choose a period, or keep continuous sync on. Otherwise nothing would be collected." : null
  const canConnect = found !== undefined && !isConnected && (isAccessible || NOT_VERIFIED.has(found.reason)) && !error && !nothingChosen

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!canConnect) return
    onBusyChange(true)
    connect.mutate(
      { body: { repository, continuousSync: following, ...(period && { history: period }) } },
      {
        onSuccess: added => {
          showToast(`Connected ${added.repository}`)
          onConnected(added)
        },
        onSettled: () => onBusyChange(false),
      },
    )
  }

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <ModalBody className="flex flex-col gap-5">
        <div role="status" className="flex flex-col gap-1 rounded-[8px] bg-inset/75 px-3 py-2 text-xs text-secondary-text">
          {inspection.isLoading ? (
            <span className="flex items-center gap-2">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              Checking access…
            </span>
          ) : isAccessible && found.remote ? (
            <>
              <span className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldCheck aria-hidden="true" className="size-3.5 text-green" />
                Access verified · {found.remote.visibility}
              </span>
              {found.collectsDefaultBranch === false && (
                <span className="text-warning">
                  Its default branch is {found.remote.defaultBranch}. Only pull requests merged into {found.collectedBranch} are collected.
                </span>
              )}
              {found.remote.isArchivedOnGitHub && <span>It is archived on GitHub, so nothing new will be merged.</span>}
            </>
          ) : found ? (
            <span className="flex items-start gap-1.5">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-warning" />
              <span>
                {found.meaning} {NOT_VERIFIED.has(found.reason) && "You can connect it now. Access is checked again when it is read."}
              </span>
            </span>
          ) : null}
          {isKnown && <span>Some of its pull requests are here already. They stay as they are.</span>}
          {isConnected && <span>This repository is connected already. Use Import a period on it to add earlier pull requests.</span>}
        </div>
        {inspection.error && <ApiErrorBanner error={inspection.error} onRetry={() => void inspection.refetch()} />}

        <HistoryFields scope={scope} now={now} error={error} disabled={connect.isPending} onChange={setScope} />

        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium text-foreground">Continuous sync</span>
            <span className="text-xs text-muted-foreground">
              {following
                ? `New merges are read ${syncEverySeconds ? `about every ${formatSyncInterval(syncEverySeconds)}` : "automatically"}. The interval is one setting for the whole workspace.`
                : "Only the period above is imported, once."}
            </span>
          </div>
          <Switch label="Continuous sync" checked={following} onCheckedChange={setFollowing} disabled={connect.isPending} />
        </div>
        <ErrorText>{nothingChosen}</ErrorText>

        <div className="flex flex-col gap-2.5 border-t border-hairline-subtle pt-4">
          <ScopeReview source={repository} scope={describeScope(scope, now)} following={following ? "On" : "Off"} />
          {scope.choice !== "future" && (
            <p className="text-xs text-muted-foreground">
              How many pull requests that is, is not known before GitHub was read. The progress shows them as they are found.
            </p>
          )}
          <CostNote progress={progress} item="Each pull request" />
        </div>
        {connect.error && <ApiErrorBanner error={connect.error} />}
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="outline" disabled={connect.isPending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canConnect || connect.isPending}>
          <Plus aria-hidden="true" className="size-3.5" />
          <span>{connect.isPending ? "Connecting…" : "Connect repository"}</span>
        </Button>
      </ModalFooter>
    </form>
  )
}

// Choose a repository, see that it can be read, select what is collected, and confirm.
export function ConnectRepositoryDialog({
  open,
  branch = "main",
  syncEverySeconds,
  onConnected,
  onClose,
}: {
  open: boolean
  branch?: string
  syncEverySeconds?: number
  onConnected: (repo: RepositoryView) => void
  onClose: () => void
}) {
  const [repository, setRepository] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const handleClose = () => {
    setRepository(null)
    onClose()
  }
  return (
    <Modal
      open={open}
      onOpenChange={next => !next && handleClose()}
      title={repository ?? "Connect GitHub repository"}
      description={`Collects pull requests that were merged into ${branch}.`}
      back={repository !== null}
      onBack={() => setRepository(null)}
      locked={isBusy}
    >
      {repository === null ? (
        <ChooseRepository onChoose={setRepository} />
      ) : (
        <ConfirmScope
          key={repository}
          repository={repository}
          syncEverySeconds={syncEverySeconds}
          onBusyChange={setIsBusy}
          onCancel={handleClose}
          onConnected={added => {
            onConnected(added)
            handleClose()
          }}
        />
      )}
    </Modal>
  )
}
