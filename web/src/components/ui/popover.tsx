import { Popover as RadixPopover } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export const Popover = RadixPopover.Root
export const PopoverTrigger = RadixPopover.Trigger
export const PopoverAnchor = RadixPopover.Anchor
export const PopoverClose = RadixPopover.Close

export function PopoverContent({ className, align = "start", sideOffset = 6, collisionPadding = 10, ...props }: ComponentProps<typeof RadixPopover.Content>) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-120 overflow-hidden rounded-[10px] border border-hairline bg-card text-foreground shadow-[var(--shadow-float)] outline-none animate-[bl-appear_var(--motion)_ease-out]",
          className,
        )}
        {...props}
      />
    </RadixPopover.Portal>
  )
}
