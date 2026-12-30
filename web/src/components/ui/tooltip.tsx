import type { LucideIcon } from "lucide-react"
import { Tooltip as RadixTooltip } from "radix-ui"
import type { ButtonHTMLAttributes, ReactNode } from "react"
import { cn } from "@/lib/utils"

export function TooltipProvider({ children, delayDuration = 380 }: { children: ReactNode; delayDuration?: number }) {
  return <RadixTooltip.Provider delayDuration={delayDuration}>{children}</RadixTooltip.Provider>
}

export function Tooltip({
  content,
  children,
  side = "top",
  sideOffset = 6,
  delayDuration,
  open,
  onOpenChange,
  className,
}: {
  content: ReactNode
  children: ReactNode
  side?: "top" | "right" | "bottom" | "left"
  sideOffset?: number
  delayDuration?: number
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
}) {
  return (
    <RadixTooltip.Root open={open} onOpenChange={onOpenChange} delayDuration={delayDuration}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            "z-130 select-none rounded-[6px] bg-foreground px-2.5 py-1 text-xs text-background shadow-[var(--shadow-float)] animate-[bl-appear_var(--motion)_ease-out]",
            className,
          )}
        >
          {content}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}

export type ToolButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: LucideIcon
  label: string
  iconSize?: number
}

export function ToolButton({ icon: Icon, label, iconSize = 17, className, type = "button", ...props }: ToolButtonProps) {
  return (
    <Tooltip content={label}>
      <button
        // oxlint-disable-next-line react/button-has-type -- `type` defaults to "button" and is typed as ButtonHTMLAttributes["type"]
        type={type}
        aria-label={label}
        className={cn(
          "inline-flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground transition-colors duration-150 hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-default disabled:opacity-50",
          className,
        )}
        {...props}
      >
        <Icon aria-hidden="true" style={{ width: iconSize, height: iconSize }} strokeWidth={1.8} />
      </button>
    </Tooltip>
  )
}
