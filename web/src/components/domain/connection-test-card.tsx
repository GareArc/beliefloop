import { ConnectionOutcome, type ConnectionTest } from "@beliefloop/contracts/http"
import { AlertCircle, CheckCircle2, CircleHelp, Info } from "lucide-react"
import { RelativeTime } from "@/components/domain/relative-time"
import { connectionFactKey, connectionOutcomeKey } from "@/features/auth/setup-helpers"
import { useI18n } from "@/i18n"
import { cn } from "@/lib/utils"

export function ConnectionTestCard({ result }: { result: ConnectionTest }) {
  const { t } = useI18n()

  const isAccepted = result.outcome === ConnectionOutcome.Accepted
  const isRefused = result.outcome === ConnectionOutcome.Refused

  const Icon = isAccepted ? CheckCircle2 : isRefused ? AlertCircle : CircleHelp

  return (
    <div
      role="status"
      data-outcome={result.outcome}
      className={cn(
        "flex flex-col gap-3 rounded-[10px] border p-4 text-xs",
        isAccepted
          ? "border-[color-mix(in_srgb,var(--green)_30%,transparent)] bg-[color-mix(in_srgb,var(--match-soft)_55%,var(--background))]"
          : isRefused
            ? "border-[color-mix(in_srgb,var(--destructive)_32%,transparent)] bg-[color-mix(in_srgb,var(--red-bg)_50%,var(--background))]"
            : "border-hairline bg-inset",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden="true" className={cn("size-4 flex-none", isAccepted ? "text-green" : isRefused ? "text-destructive" : "text-warning")} />
        <strong className="text-sm font-semibold text-foreground">{t(connectionOutcomeKey(result.outcome))}</strong>
        <RelativeTime value={result.testedAt} className="ml-auto text-muted-foreground" />
      </div>

      {result.proven.length > 0 && (
        <div className="space-y-1.5">
          <p className="font-medium text-secondary-text">{t("connectionTest.provenTitle")}</p>
          <ul className="space-y-1">
            {result.proven.map(fact => (
              <li key={fact} className="flex items-start gap-2 text-foreground">
                <CheckCircle2 aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-green" />
                <span>{t(connectionFactKey(fact))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.unproven.length > 0 && (
        <div className="space-y-1.5 border-t border-hairline-subtle pt-2.5">
          <p className="font-medium text-muted-foreground">{t("connectionTest.unprovenTitle")}</p>
          <ul className="space-y-1">
            {result.unproven.map(fact => (
              <li key={fact} className="flex items-start gap-2 text-muted-foreground">
                <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                <span>{t(connectionFactKey(fact))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
