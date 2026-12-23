import { cva, type VariantProps } from "class-variance-authority"
import type * as React from "react"
import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-border bg-card text-foreground",
        observed: "border-observed/25 bg-observed/10 text-observed",
        asserted: "border-asserted/25 bg-asserted/10 text-asserted",
        inferred: "border-inferred/25 bg-inferred/10 text-inferred",
        tension: "border-tension/25 bg-tension/10 text-tension",
        retired: "border-retired/30 bg-retired/10 text-retired",
      },
    },
    defaultVariants: {
      variant: "outline",
    },
  },
)

export type BadgeProps = React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, className }))} {...props} />
}
