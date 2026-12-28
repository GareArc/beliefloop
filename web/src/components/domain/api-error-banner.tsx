import { ApiErrorCode } from "@beliefloop/contracts/http"
import { AlertCircle, Clock3, RefreshCw, ShieldAlert } from "lucide-react"
import { ApiRequestError, hasCode } from "@/api/client"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function isPlannedError(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false
  return error.status === 501 || (error.code as string) === "not_implemented"
}

export function ApiErrorBanner({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  if (!error) return null

  if (isPlannedError(error)) {
    return (
      <div
        role="status"
        className={cn("flex items-start gap-2.5 rounded-[8px] border border-hairline bg-inset px-3.5 py-2.5 text-xs text-secondary-text", className)}
      >
        <Clock3 aria-hidden="true" className="mt-0.5 size-4 flex-none text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-medium text-foreground">Feature pending</p>
          <p className="text-muted-foreground">This operation is planned and not enabled on the current server yet.</p>
        </div>
      </div>
    )
  }

  const isForbidden = hasCode(error, ApiErrorCode.Forbidden)
  const isConflict = hasCode(error, ApiErrorCode.Conflict)
  const isRetryable = error instanceof ApiRequestError ? error.retryable : false
  const message = error instanceof Error ? error.message : "An unexpected error occurred."

  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2.5 rounded-[8px] border px-3.5 py-2.5 text-xs",
        isConflict
          ? "border-[color-mix(in_srgb,var(--orange)_32%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_45%,var(--background))] text-warning"
          : "border-[color-mix(in_srgb,var(--destructive)_32%,transparent)] bg-[color-mix(in_srgb,var(--red-bg)_55%,var(--background))] text-destructive",
        className,
      )}
    >
      {isForbidden ? (
        <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 flex-none" />
      ) : (
        <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium leading-snug">{message}</p>
        {isConflict && <p className="text-muted-foreground">The record changed in the meantime. The view has been refreshed with the latest state.</p>}
      </div>
      {onRetry && isRetryable && (
        <Button size="sm" variant="outline" onClick={onRetry} className="min-h-7 px-2.5 text-xs">
          <RefreshCw aria-hidden="true" className="size-3.5" />
          Retry
        </Button>
      )}
    </div>
  )
}
