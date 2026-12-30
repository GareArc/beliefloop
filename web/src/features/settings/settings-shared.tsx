import type { SecretState } from "@beliefloop/contracts/http"
import { AlertTriangle, Lock, RotateCcw, ShieldAlert, X } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { classifySecretState } from "@/features/settings/settings-helpers"
import { cn } from "@/lib/utils"

// Unified single-column stacked settings section: clean header (with optional right action) above one bg-card surface.
export function SettingsGroup({
  title,
  description,
  action,
  children,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn("flex flex-col gap-2.5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold tracking-[-0.01em] text-foreground">{title}</h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      <div className="min-w-0 overflow-hidden rounded-[10px] border border-hairline bg-card">{children}</div>
    </section>
  )
}

export function SettingsCardFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center justify-end gap-2 border-t border-hairline-subtle bg-inset/45 px-4 py-2.5", className)}>{children}</div>
  )
}

export function SettingsResetGroup({ description, disabled, onReset }: { description: string; disabled?: boolean; onReset: () => void }) {
  return (
    <SettingsGroup title="Reset">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-secondary-text">{description}</p>
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onReset}>
          <RotateCcw aria-hidden="true" className="size-3.5" />
          <span>Reset to defaults</span>
        </Button>
      </div>
    </SettingsGroup>
  )
}

export function ReadOnlyEncryptionBanner({ canClear = false }: { canClear?: boolean }) {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-[8px] border border-[color-mix(in_srgb,var(--warning)_28%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_45%,var(--background))] px-3.5 py-2.5 text-xs"
    >
      <Lock aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-warning" />
      <p className="leading-relaxed text-secondary-text">
        Read-only: secret encryption is not enabled on this server. Ask your server operator to enable settings encryption.
        {canClear ? " Clearing an existing token still works." : ""}
      </p>
    </div>
  )
}

export function SecretStateBadge({ state }: { state: SecretState }) {
  const kind = classifySecretState(state)
  if (kind === "unreadable") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
        <span>Unreadable · re-enter</span>
      </span>
    )
  }
  if (kind === "set") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-secondary-text">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-green" />
        <span>Key stored</span>
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
      <span>No key</span>
    </span>
  )
}

export function ConflictNotice({ changes, onDismiss }: { changes: string[]; onDismiss: () => void }) {
  if (changes.length === 0) return null
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-[8px] border border-[color-mix(in_srgb,var(--warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_50%,var(--background))] px-3.5 py-2.5 text-xs"
    >
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-warning" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold text-foreground">Updated by another Admin — latest values loaded, your edits kept:</p>
        <ul className="list-disc space-y-0.5 pl-4 text-secondary-text">
          {changes.map(line => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Dismiss conflict notice" onClick={onDismiss} className="size-6 flex-none">
        <X aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  )
}

export function AdminAccessRequired({ menuButton, statusIndicator }: { menuButton?: ReactNode; statusIndicator?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Settings</h1>
        <div className="ml-auto flex items-center">{statusIndicator}</div>
      </header>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState icon={ShieldAlert} title="Admin access required" description="Only workspace Admins can view or change live workspace settings." />
      </div>
    </div>
  )
}
