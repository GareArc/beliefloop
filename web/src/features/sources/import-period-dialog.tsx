import type { RepositoryView } from "@beliefloop/contracts/http"
import { type FormEvent, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { splitRepository } from "@/features/sources/intake-helpers"
import { CostNote, HistoryFields, ScopeReview } from "@/features/sources/scope-fields"
import { describeScope, periodOf, type ScopeDraft } from "@/features/sources/source-scope"
import { useUiStore } from "@/store/ui"

// The historical import of a repository that is connected already. It changes nothing about its continuous sync.
export function ImportPeriodDialog({ repo, onClose }: { repo: RepositoryView; onClose: () => void }) {
  const showToast = useUiStore(state => state.showToast)
  const [now] = useState(() => Date.now())
  const [scope, setScope] = useState<ScopeDraft>({ choice: "30", from: "", to: "" })
  const progress = useApiQuery("getIngestionProgress").data
  const backfill = useApiMutation("backfillRepository")
  const { period, error } = periodOf(scope, now)

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!period) return
    backfill.mutate(
      { params: splitRepository(repo.repository), body: period },
      {
        onSuccess: () => {
          showToast(`Import of ${repo.repository} started`)
          onClose()
        },
      },
    )
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title={`Import a period · ${repo.repository}`}
      description="Collect pull requests that were merged in a period."
      locked={backfill.isPending}
    >
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="flex flex-col gap-5">
          <p className="text-xs leading-relaxed text-secondary-text">
            Collects pull requests merged into <span className="font-mono">{repo.branch}</span> in this period, once. Pull requests that are known already are
            not read again.
          </p>
          <HistoryFields scope={scope} now={now} error={error} withFuture={false} disabled={backfill.isPending} onChange={setScope} />
          <div className="flex flex-col gap-2.5 border-t border-hairline-subtle pt-4">
            <ScopeReview
              scopeLabel="Period"
              source={repo.repository}
              scope={describeScope(scope, now)}
              following={repo.continuousSync ? "On, unchanged" : "Off, unchanged"}
            />
            <p className="text-xs text-muted-foreground">
              How many pull requests that is, is not known before GitHub was read. The progress shows them as they are found.
            </p>
            <CostNote progress={progress} item="Each pull request" />
          </div>
          {backfill.error && <ApiErrorBanner error={backfill.error} />}
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="outline" disabled={backfill.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!period || backfill.isPending}>
            {backfill.isPending ? "Starting…" : "Import period"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  )
}
