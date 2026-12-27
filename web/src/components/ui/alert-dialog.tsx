import { AlertDialog as RadixAlertDialog } from "radix-ui"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type ConfirmDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  pending?: boolean
  confirmDisabled?: boolean
  onConfirm: () => void
  className?: string
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = false,
  pending = false,
  confirmDisabled = false,
  onConfirm,
  className,
}: ConfirmDialogProps) {
  return (
    <RadixAlertDialog.Root open={open} onOpenChange={next => (!next && pending ? undefined : onOpenChange(next))}>
      <RadixAlertDialog.Portal>
        <RadixAlertDialog.Overlay className="fixed inset-0 z-70 bg-[var(--overlay)] animate-[bl-appear_var(--motion)_ease-out]" />
        <RadixAlertDialog.Content
          data-slot="alert-dialog-content"
          onEscapeKeyDown={event => {
            if (pending) event.preventDefault()
          }}
          className={cn(
            "fixed left-1/2 top-1/2 z-80 flex max-h-[min(92dvh,880px)] w-[min(calc(100vw-32px),420px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[14px] bg-card shadow-[var(--shadow-strong)] outline-none animate-[bl-pop_var(--motion)_ease-out]",
            className,
          )}
        >
          <header className="flex min-h-14 flex-none items-center px-6 pt-5 pb-1">
            <RadixAlertDialog.Title className="min-w-0 flex-1 truncate text-base font-semibold tracking-[-0.015em] text-foreground">
              {title}
            </RadixAlertDialog.Title>
          </header>

          <div className="bl-scroll min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-6 py-4">
            <RadixAlertDialog.Description className="text-sm leading-relaxed text-secondary-text">{description}</RadixAlertDialog.Description>
            {children}
          </div>

          <footer className="flex flex-none flex-wrap items-center justify-end gap-2 px-6 pt-2 pb-5">
            <RadixAlertDialog.Cancel asChild>
              <Button variant="outline" disabled={pending}>
                {cancelLabel}
              </Button>
            </RadixAlertDialog.Cancel>
            <RadixAlertDialog.Action asChild>
              <Button
                variant={destructive ? "destructive" : "default"}
                disabled={pending || confirmDisabled}
                onClick={event => {
                  event.preventDefault()
                  onConfirm()
                }}
              >
                {confirmLabel}
              </Button>
            </RadixAlertDialog.Action>
          </footer>
        </RadixAlertDialog.Content>
      </RadixAlertDialog.Portal>
    </RadixAlertDialog.Root>
  )
}
