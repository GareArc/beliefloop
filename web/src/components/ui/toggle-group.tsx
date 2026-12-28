import { cva, type VariantProps } from "class-variance-authority"
import { Toggle as RadixToggle, ToggleGroup as RadixToggleGroup } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export const toggleVariants = cva(
  "inline-flex flex-none cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-default disabled:opacity-50",
  {
    variants: {
      variant: {
        subtle:
          "h-7 rounded-[6px] px-2 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground data-[state=on]:bg-selected data-[state=on]:font-semibold data-[state=on]:text-purple",
        pill: "rounded-full px-2.5 py-1 text-xs font-medium text-secondary-text hover:bg-hover hover:text-foreground data-[state=on]:bg-accent data-[state=on]:text-purple",
        "pill-inset":
          "rounded-full bg-inset px-2.5 py-1 text-xs font-medium text-secondary-text hover:bg-hover hover:text-foreground data-[state=on]:bg-accent data-[state=on]:text-purple",
        outline:
          "min-h-7 rounded-[6px] border border-hairline bg-background px-2.5 py-1 text-xs font-normal text-secondary-text hover:border-hairline-strong hover:bg-hover hover:text-foreground data-[state=on]:border-[color-mix(in_srgb,var(--primary)_40%,transparent)] data-[state=on]:bg-selected data-[state=on]:font-semibold data-[state=on]:text-purple",
        segmented:
          "rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs",
      },
    },
    defaultVariants: {
      variant: "pill",
    },
  },
)

export function Toggle({ className, variant, ...props }: ComponentProps<typeof RadixToggle.Root> & VariantProps<typeof toggleVariants>) {
  return <RadixToggle.Root data-slot="toggle" className={cn(toggleVariants({ variant }), className)} {...props} />
}

export function ToggleGroup({ className, ...props }: ComponentProps<typeof RadixToggleGroup.Root>) {
  return <RadixToggleGroup.Root data-slot="toggle-group" className={cn("flex flex-wrap items-center gap-1", className)} {...props} />
}

export function ToggleGroupItem({ className, variant, ...props }: ComponentProps<typeof RadixToggleGroup.Item> & VariantProps<typeof toggleVariants>) {
  return <RadixToggleGroup.Item data-slot="toggle-group-item" className={cn(toggleVariants({ variant }), className)} {...props} />
}
