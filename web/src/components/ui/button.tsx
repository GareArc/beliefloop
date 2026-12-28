import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"
import type { ButtonHTMLAttributes } from "react"
import { cn } from "@/lib/utils"

export const buttonVariants = cva(
  "inline-flex flex-none cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius)] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-default disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary-hover disabled:bg-hover disabled:text-muted-foreground disabled:opacity-100",
        destructive: "bg-[#bb3743] text-white hover:bg-[#a42d38] disabled:bg-hover disabled:text-muted-foreground disabled:opacity-100",
        outline: "border border-hairline-strong bg-card text-secondary-text hover:bg-hover hover:text-foreground",
        secondary: "bg-selected font-semibold text-purple hover:bg-hover hover:text-foreground",
        ghost: "text-muted-foreground hover:bg-hover hover:text-foreground",
        link: "h-auto min-h-0 p-0 text-purple hover:underline underline-offset-3",
      },
      size: {
        default: "min-h-9 px-3.5 py-1.5 text-[0.8125rem]",
        sm: "min-h-8 px-3 py-1 text-[0.8125rem]",
        icon: "size-[30px] rounded-[6px] p-0",
        "icon-sm": "size-7 rounded-[6px] p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }

export function Button({ className, variant, size, asChild = false, type = "button", ...props }: ButtonProps) {
  if (asChild) {
    return <Slot.Root data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />
  }
  // oxlint-disable-next-line react/button-has-type -- `type` defaults to "button" and is typed as ButtonHTMLAttributes["type"]
  return <button type={type} data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />
}
