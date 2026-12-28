import { Tabs as RadixTabs } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export function Tabs({ className, ...props }: ComponentProps<typeof RadixTabs.Root>) {
  return <RadixTabs.Root data-slot="tabs" className={cn(className)} {...props} />
}

export type TabsVariant = "underline" | "segmented"

export function TabsList({ className, variant = "underline", ...props }: ComponentProps<typeof RadixTabs.List> & { variant?: TabsVariant }) {
  return (
    <RadixTabs.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(
        variant === "segmented"
          ? "flex items-center gap-1 rounded-[var(--radius)] bg-inset p-1"
          : "-mb-px flex items-center gap-1 overflow-x-auto [scrollbar-width:none]",
        className,
      )}
      {...props}
    />
  )
}

export function TabsTrigger({
  className,
  variant = "underline",
  onPointerDown,
  onKeyDown,
  onBlur,
  ...props
}: ComponentProps<typeof RadixTabs.Trigger> & { variant?: TabsVariant }) {
  return (
    <RadixTabs.Trigger
      data-slot="tabs-trigger"
      data-variant={variant}
      onPointerDown={event => {
        // Radix calls element.focus() programmatically inside onMouseDown, which can trigger :focus-visible on mouse clicks.
        event.currentTarget.dataset.pointerFocus = "true"
        onPointerDown?.(event)
      }}
      onKeyDown={event => {
        delete event.currentTarget.dataset.pointerFocus
        onKeyDown?.(event)
      }}
      onBlur={event => {
        delete event.currentTarget.dataset.pointerFocus
        onBlur?.(event)
      }}
      className={cn(
        variant === "segmented"
          ? "flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-3 py-1.5 text-xs font-medium text-secondary-text transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] data-[pointer-focus]:focus-visible:outline-none disabled:cursor-default disabled:opacity-50 data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs"
          : "inline-flex flex-none cursor-pointer items-center gap-1.5 rounded-t-[6px] whitespace-nowrap border-b-2 border-transparent px-3 py-2.5 text-[0.8125rem] font-medium text-secondary-text transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] data-[pointer-focus]:focus-visible:outline-none disabled:cursor-default disabled:opacity-50 data-[state=active]:border-purple data-[state=active]:font-semibold data-[state=active]:text-purple",
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }: ComponentProps<typeof RadixTabs.Content>) {
  return <RadixTabs.Content data-slot="tabs-content" className={cn("outline-none", className)} {...props} />
}
