import { Check, ChevronDown } from "lucide-react"
import { Select as RadixSelect } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export const Select = RadixSelect.Root
export const SelectGroup = RadixSelect.Group
export const SelectValue = RadixSelect.Value

export type SelectTriggerProps = ComponentProps<typeof RadixSelect.Trigger> & {
  variant?: "outline" | "filled"
  size?: "sm" | "default"
}

export function SelectTrigger({ className, variant = "filled", size = "default", children, ...props }: SelectTriggerProps) {
  return (
    <RadixSelect.Trigger
      data-slot="select-trigger"
      className={cn(
        "inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius)] text-left text-foreground transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground [&>span]:min-w-0 [&>span]:truncate",
        variant === "outline" ? "border border-hairline bg-background hover:bg-hover" : "bg-input hover:bg-hover",
        size === "sm" ? "min-h-8 px-2.5 py-1.5 text-xs font-medium" : "min-h-9 px-3 py-2 text-sm",
        className,
      )}
      {...props}
    >
      {children}
      <RadixSelect.Icon asChild>
        <ChevronDown aria-hidden="true" className="size-3.5 flex-none text-muted-foreground" strokeWidth={1.8} />
      </RadixSelect.Icon>
    </RadixSelect.Trigger>
  )
}

export function SelectContent({ className, children, position = "popper", sideOffset = 4, ...props }: ComponentProps<typeof RadixSelect.Content>) {
  return (
    <RadixSelect.Portal>
      <RadixSelect.Content
        data-slot="select-content"
        position={position}
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(
          "z-130 max-h-[min(320px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-[10px] border border-hairline-subtle bg-card text-[0.8125rem] text-foreground shadow-[var(--shadow-float)] animate-[bl-appear_var(--motion)_ease-out]",
          className,
        )}
        {...props}
      >
        <RadixSelect.Viewport className="bl-scroll max-h-[min(312px,var(--radix-select-content-available-height))] overflow-y-auto p-1.5">
          {children}
        </RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  )
}

export function SelectLabel({ className, ...props }: ComponentProps<typeof RadixSelect.Label>) {
  return <RadixSelect.Label className={cn("px-2.5 py-1.5 text-xs text-muted-foreground", className)} {...props} />
}

export function SelectItem({ className, children, ...props }: ComponentProps<typeof RadixSelect.Item>) {
  return (
    <RadixSelect.Item
      data-slot="select-item"
      className={cn(
        "relative flex min-h-8 cursor-pointer items-center gap-2 rounded-[6px] py-1.5 pr-8 pl-2.5 text-xs text-foreground outline-none select-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-hover",
        className,
      )}
      {...props}
    >
      <RadixSelect.ItemText>{children}</RadixSelect.ItemText>
      <RadixSelect.ItemIndicator className="absolute right-2 inline-flex items-center justify-center text-purple">
        <Check aria-hidden="true" className="size-3.5" strokeWidth={2} />
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  )
}

export function SelectSeparator({ className, ...props }: ComponentProps<typeof RadixSelect.Separator>) {
  return <RadixSelect.Separator className={cn("my-1.5 h-px bg-hairline-subtle", className)} {...props} />
}
