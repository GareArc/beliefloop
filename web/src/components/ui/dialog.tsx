import { ChevronLeft, X } from "lucide-react"
import { Dialog as RadixDialog } from "radix-ui"
import { type ReactNode, useRef } from "react"
import { ToolButton } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export type ModalStyle = "dialog" | "compact" | "command" | "sheet-right" | "sheet-left"

export type ModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: string
  modalStyle?: ModalStyle
  back?: boolean
  onBack?: () => void
  onCloseAll?: () => void
  locked?: boolean
  extra?: ReactNode
  children: ReactNode
  className?: string
}

const CONTENT_STYLES: Record<ModalStyle, string> = {
  dialog:
    "fixed left-1/2 top-1/2 z-80 flex max-h-[min(92dvh,880px)] w-[min(calc(100vw-32px),536px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[14px] bg-card shadow-[var(--shadow-strong)] outline-none animate-[bl-pop_var(--motion)_ease-out]",
  compact:
    "fixed left-1/2 top-1/2 z-80 flex max-h-[min(92dvh,880px)] w-[min(calc(100vw-32px),420px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[14px] bg-card shadow-[var(--shadow-strong)] outline-none animate-[bl-pop_var(--motion)_ease-out]",
  command:
    "fixed left-1/2 top-1/2 z-80 flex max-h-[min(92dvh,880px)] w-[min(calc(100vw-24px),620px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[14px] bg-card shadow-[var(--shadow-strong)] outline-none animate-[bl-pop_var(--motion)_ease-out]",
  "sheet-right":
    "fixed inset-y-0 right-0 z-80 flex h-full w-[min(100vw,512px)] flex-col bg-card shadow-[var(--shadow-strong)] outline-none animate-[bl-drawer-right_var(--slide)_ease-out]",
  "sheet-left":
    "fixed inset-y-0 left-0 z-80 flex h-full w-[min(100vw,292px)] flex-col bg-sidebar shadow-[var(--shadow-strong)] outline-none animate-[bl-drawer-left_var(--slide)_ease-out]",
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  modalStyle = "dialog",
  back = false,
  onBack,
  onCloseAll,
  locked = false,
  extra,
  children,
  className,
}: ModalProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const isSheet = modalStyle === "sheet-right" || modalStyle === "sheet-left"
  const handleClose = () => {
    if (locked) return
    if (isSheet && onCloseAll) onCloseAll()
    else onOpenChange(false)
  }

  return (
    <RadixDialog.Root open={open} onOpenChange={next => (!next && locked ? undefined : onOpenChange(next))}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay
          className={cn(
            "fixed inset-0 z-70 animate-[bl-appear_var(--motion)_ease-out]",
            isSheet ? "bg-[color-mix(in_srgb,var(--overlay)_60%,transparent)]" : "bg-[var(--overlay)]",
          )}
        />
        <RadixDialog.Content
          ref={contentRef}
          data-slot={isSheet ? "sheet-content" : "dialog-content"}
          aria-describedby={description ? undefined : undefined}
          onOpenAutoFocus={event => {
            event.preventDefault()
            const target =
              contentRef.current?.querySelector<HTMLElement>("[data-initial]") ?? contentRef.current?.querySelector<HTMLElement>("[data-modal-title]")
            target?.focus({ preventScroll: true })
          }}
          onEscapeKeyDown={event => {
            if (locked) event.preventDefault()
          }}
          onPointerDownOutside={event => {
            if (locked) event.preventDefault()
          }}
          className={cn(CONTENT_STYLES[modalStyle], className)}
        >
          <header
            className={cn(
              "flex min-h-14 flex-none items-center gap-2 px-6 pt-5 pb-1",
              modalStyle === "sheet-left" && "bg-sidebar px-4 py-3",
              modalStyle === "sheet-right" && "border-b border-hairline-subtle px-5 py-3",
            )}
          >
            {back && onBack && <ToolButton icon={ChevronLeft} label="Back" onClick={onBack} disabled={locked} />}
            <RadixDialog.Title
              data-modal-title=""
              tabIndex={-1}
              className="min-w-0 flex-1 truncate text-base font-semibold tracking-[-0.015em] text-foreground outline-none"
            >
              {title}
            </RadixDialog.Title>
            {extra}
            {!locked && <ToolButton icon={X} label="Close" onClick={handleClose} />}
          </header>
          {description && <RadixDialog.Description className="sr-only">{description}</RadixDialog.Description>}
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

export function ModalBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("bl-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5", className)}>{children}</div>
}

export function ModalFooter({ className, children }: { className?: string; children: ReactNode }) {
  return <footer className={cn("flex flex-none flex-wrap items-center justify-end gap-2 px-6 pt-2 pb-5", className)}>{children}</footer>
}
