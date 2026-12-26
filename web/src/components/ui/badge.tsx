import { cva, type VariantProps } from "class-variance-authority"
import type { HTMLAttributes } from "react"
import { cn } from "@/lib/utils"

export const badgeVariants = cva("inline-flex flex-none items-center gap-1 whitespace-nowrap rounded-[5px] text-xs font-medium leading-snug", {
  variants: {
    variant: {
      neutral: "bg-muted px-2 py-0.5 text-secondary-text",
      purple: "bg-selected px-2 py-0.5 text-purple",
      success: "bg-match-soft px-2 py-0.5 text-green",
      warning: "bg-difference-soft px-2 py-0.5 text-difference",
      danger: "bg-conflict-soft px-2 py-0.5 text-conflict",
      outline: "border border-hairline px-2 py-0.5 text-secondary-text",
    },
  },
  defaultVariants: {
    variant: "neutral",
  },
})

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
}
