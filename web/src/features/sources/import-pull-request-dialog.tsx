import type { Material, PullRequestView } from "@beliefloop/contracts/http"
import { ExternalLink, FileSearch, GitPullRequest, Loader2 } from "lucide-react"
import { type FormEvent, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { ErrorText, Field, Input } from "@/components/ui/input"
import { formatBytes, PROCESSING_REASON_LABELS } from "@/features/sources/intake-helpers"
import { CostNote, ScopeReview } from "@/features/sources/scope-fields"
import { pullRequestUrlError } from "@/features/sources/source-scope"
import { useUiStore } from "@/store/ui"

const STATE_LABELS = { open: "Open", closed: "Closed without merging", merged: "Merged" } as const

function MaterialPreview({ material }: { material: Material }) {
  const { title, origin, pullRequest, coverage, limitations, text, lines, bytes } = material
  if (!pullRequest) return null
  return (
    <section aria-label="Pull request preview" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span className="font-mono text-foreground">
            {pullRequest.repository}#{pullRequest.number}
          </span>
          <span>
            {STATE_LABELS[pullRequest.state]}
            {pullRequest.isDraft ? ", draft" : ""} · into <span className="font-mono">{pullRequest.baseBranch}</span>
          </span>
          {pullRequest.mergedAt && <RelativeTime value={pullRequest.mergedAt} />}
          <span className="font-mono">{pullRequest.headRevision.slice(0, 12)}</span>
          {origin.url && (
            <a href={origin.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-purple hover:underline">
              GitHub <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          )}
        </p>
      </div>
      <p className="text-xs leading-relaxed text-secondary-text">{coverage}</p>
      {limitations.map(limitation => (
        <p key={limitation} className="text-xs text-warning">
          {limitation}
        </p>
      ))}
      <pre
        aria-label="Content"
        className="bl-scroll max-h-[220px] overflow-auto rounded-[8px] bg-inset px-3 py-2 font-mono text-[11px] leading-relaxed text-secondary-text"
      >
        {text}
      </pre>
      <p className="text-[11px] text-muted-foreground tabular-nums">
        {lines} lines · {formatBytes(bytes)}
      </p>
    </section>
  )
}

// One pull request by its address. Reading it stores nothing. Taking it in is a second step of its own.
export function ImportPullRequestDialog({ onImported, onClose }: { onImported: (pullRequest: PullRequestView) => void; onClose: () => void }) {
  const showToast = useUiStore(state => state.showToast)
  const [url, setUrl] = useState("")
  const [error, setError] = useState<string | null>(null)
  const read = useApiMutation("readMaterial")
  const take = useApiMutation("importPullRequest")
  const progress = useApiQuery("getIngestionProgress").data
  const repositories = useApiQuery("listRepositories", { query: { archived: false } }).data?.repositories

  const material = read.data
  const pullRequest = material?.pullRequest
  const record = pullRequest?.record
  const known = repositories?.find(({ repository }) => repository === pullRequest?.repository)
  // A known one waits while its repository is disabled, and a failed one cannot be retried then. Asking for it alone allows it.
  const isFailed = record?.status.reason === "failed"
  const isHeld = record?.status.reason === "disabled" || (isFailed && known?.enabled === false && !record.allowedActions.includes("retry"))
  const canAskFor = pullRequest !== undefined && pullRequest !== null && pullRequest.importRefusal === null && (!record || isHeld)
  const following = known?.continuousSync ? "Repository already synced, unchanged" : "Off. The repository is not followed"

  const handleRead = (event: FormEvent) => {
    event.preventDefault()
    const problem = pullRequestUrlError(url)
    setError(problem)
    if (!problem) read.mutate({ body: { type: "pull_request", url: url.trim() } })
  }
  const handleImport = () => {
    if (!pullRequest || !material?.origin.url) return
    take.mutate(
      { body: { url: material.origin.url, headRevision: pullRequest.headRevision } },
      {
        onSuccess: ({ pullRequest: imported, isNew }) => {
          showToast(
            `${imported.repository}#${imported.number} ${isNew ? "is imported" : isFailed && isHeld ? "can be retried now" : isHeld ? "is no longer held" : "was imported before"}`,
          )
          onImported(imported)
          onClose()
        },
      },
    )
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title="Import a pull request"
      description="Read one pull request, and take it in if it is useful."
      locked={take.isPending}
    >
      <ModalBody className="flex flex-col gap-5">
        <form onSubmit={handleRead} className="flex flex-col gap-2">
          <Field label="Pull request address" htmlFor="import-pull-request-url" hint="Previewing it stores nothing and makes no model call.">
            <div className="flex items-center gap-2">
              <Input
                id="import-pull-request-url"
                data-initial=""
                value={url}
                disabled={read.isPending || take.isPending}
                onChange={event => {
                  setUrl(event.target.value)
                  setError(null)
                  // What is shown belongs to another address.
                  read.reset()
                  take.reset()
                }}
                placeholder="https://github.com/owner/name/pull/123"
                className="font-mono text-xs"
              />
              <Button type="submit" variant="outline" disabled={!url.trim() || read.isPending || take.isPending}>
                {read.isPending ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : <FileSearch aria-hidden="true" className="size-3.5" />}
                <span>{read.isPending ? "Reading…" : "Preview"}</span>
              </Button>
            </div>
          </Field>
          <ErrorText>{error}</ErrorText>
        </form>
        {read.error && <ApiErrorBanner error={read.error} />}

        {material && <MaterialPreview material={material} />}
        {pullRequest && record && (
          <p role="status" className="rounded-[8px] bg-inset px-3 py-2 text-xs text-secondary-text">
            It is known here already: {PROCESSING_REASON_LABELS[record.status.reason].toLowerCase()}, {record.beliefCount}{" "}
            {record.beliefCount === 1 ? "Belief" : "Beliefs"}.
          </p>
        )}
        {pullRequest?.importRefusal && (
          <p role="status" className="rounded-[8px] bg-inset px-3 py-2 text-xs text-warning">
            {pullRequest.importRefusal}
          </p>
        )}
        {canAskFor && (
          <div className="flex flex-col gap-2.5 border-t border-hairline-subtle pt-4">
            <ScopeReview
              scopeLabel="Scope"
              source={`${pullRequest.repository}#${pullRequest.number}`}
              scope="This pull request only"
              following={known?.enabled === false ? `Repository stays disabled. Only this pull request ${isFailed ? "can be retried" : "is read"}` : following}
            />
            {!isFailed && <CostNote progress={progress} item="The pull request" />}
          </div>
        )}
        {take.error && <ApiErrorBanner error={take.error} />}
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="outline" disabled={take.isPending} onClick={onClose}>
          Close
        </Button>
        {record && !canAskFor ? (
          <Button
            type="button"
            onClick={() => {
              onImported(record)
              onClose()
            }}
          >
            Open its progress
          </Button>
        ) : (
          <Button type="button" disabled={!canAskFor || take.isPending} onClick={handleImport}>
            <GitPullRequest aria-hidden="true" className="size-3.5" />
            <span>{take.isPending ? "Importing…" : isFailed ? "Allow its retry" : "Import as evidence"}</span>
          </Button>
        )}
      </ModalFooter>
    </Modal>
  )
}
