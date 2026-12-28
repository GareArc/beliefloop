import type { ModelCheckOutcome } from "@beliefloop/contracts/http"
import { AlertCircle, AlertTriangle, CheckCircle2 } from "lucide-react"
import type { ReactNode } from "react"
import { OUTCOME_LABELS, type Tone } from "@/features/model-providers/model-choice"
import { cn } from "@/lib/utils"

const TONES: Record<Tone, { icon: typeof CheckCircle2; box: string; color: string }> = {
  good: { icon: CheckCircle2, box: "bg-[color-mix(in_srgb,var(--match-soft)_55%,var(--background))]", color: "text-green" },
  bad: { icon: AlertCircle, box: "bg-[color-mix(in_srgb,var(--red-bg)_50%,var(--background))]", color: "text-destructive" },
  unsure: { icon: AlertTriangle, box: "bg-inset", color: "text-warning" },
}

export function Note({ tone, title, children }: { tone: Tone; title: ReactNode; children?: ReactNode }) {
  const { icon: Icon, box, color } = TONES[tone]
  return (
    <div role="status" className={cn("flex items-start gap-2 rounded-[8px] px-3 py-2 text-xs", box)}>
      <Icon aria-hidden="true" className={cn("mt-0.5 size-3.5 flex-none", color)} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold text-foreground">{title}</p>
        {children && <div className="leading-relaxed text-secondary-text">{children}</div>}
      </div>
    </div>
  )
}

// What a provider answered. `isKeyValid` is only known where the provider looks at the key by itself.
export function OutcomeNote({ outcome, isKeyValid, children }: { outcome: ModelCheckOutcome; isKeyValid: boolean | null; children?: ReactNode }) {
  const { title, detail, tone } = OUTCOME_LABELS[outcome]
  return (
    <Note tone={tone} title={isKeyValid && outcome === "listed" ? "Connected, and the key is valid" : title}>
      <p>{detail}</p>
      {children}
    </Note>
  )
}
