import { Progress as RadixProgress } from "radix-ui"
import { cn } from "@/lib/utils"

export type ProgressProps = {
  value: number
  max?: number
  segments?: number
  label: string
  valueText?: string
  className?: string
}

export function Progress({ value, max = 100, segments, label, valueText, className }: ProgressProps) {
  const clamped = Math.max(0, Math.min(value, max))

  if (segments && segments > 0) {
    return (
      <RadixProgress.Root
        data-slot="progress"
        value={clamped}
        max={max}
        aria-label={label}
        getValueLabel={(v, m) => valueText ?? `${v} of ${m}`}
        className={cn("grid flex-1 gap-1.5", className)}
        style={{ gridTemplateColumns: `repeat(${segments}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: segments }, (_, idx) => (
          <RadixProgress.Indicator
            key={`seg-${idx}`}
            aria-hidden="true"
            className={cn("block h-1 rounded-full transition-colors", idx < clamped ? "bg-primary" : "bg-hover")}
          />
        ))}
      </RadixProgress.Root>
    )
  }

  const pct = max > 0 ? (clamped / max) * 100 : 0
  return (
    <RadixProgress.Root
      data-slot="progress"
      value={clamped}
      max={max}
      aria-label={label}
      getValueLabel={(v, m) => valueText ?? `${v} of ${m}`}
      className={cn("relative h-1.5 w-full overflow-hidden rounded-full bg-hover", className)}
    >
      <RadixProgress.Indicator className="h-full bg-primary transition-transform duration-150" style={{ transform: `translateX(-${100 - pct}%)` }} />
    </RadixProgress.Root>
  )
}
