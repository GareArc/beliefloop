import { Circle } from "lucide-react"
import { RadioGroup as RadixRadioGroup } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export function RadioGroup({ className, ...props }: ComponentProps<typeof RadixRadioGroup.Root>) {
  return <RadixRadioGroup.Root data-slot="radio-group" className={cn("flex flex-col", className)} {...props} />
}

export function RadioGroupItem({ className, ...props }: ComponentProps<typeof RadixRadioGroup.Item>) {
  return (
    <RadixRadioGroup.Item
      data-slot="radio-group-item"
      className={cn(
        "peer inline-flex size-4 flex-none cursor-pointer items-center justify-center rounded-full border border-hairline-strong bg-card text-primary transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary",
        className,
      )}
      {...props}
    >
      <RadixRadioGroup.Indicator data-slot="radio-group-indicator" className="flex items-center justify-center">
        <Circle aria-hidden="true" className="size-2 fill-current stroke-none" />
      </RadixRadioGroup.Indicator>
    </RadixRadioGroup.Item>
  )
}
