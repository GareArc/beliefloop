import { Inbox, type LucideIcon } from "lucide-react"
import type { ReactNode } from "react"
import { Brand } from "@/components/domain/brand"
import { cn } from "@/lib/utils"

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  children,
  className,
}: {
  icon?: LucideIcon
  title: string
  description?: string
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 px-6 py-12 text-center text-muted-foreground", className)}>
      <Icon aria-hidden="true" className="mb-1 size-8 text-icon" strokeWidth={1.6} />
      <div className="space-y-1">
        <p className="text-sm font-medium text-secondary-text">{title}</p>
        {description && <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  )
}

export function DetailLogoPlaceholder() {
  return (
    <section className="flex min-h-0 flex-1 items-center justify-center bg-background p-12" aria-label="Detail panel">
      <Brand width={72} height={54} grayscale surface="var(--background)" className="pointer-events-none select-none" />
    </section>
  )
}
