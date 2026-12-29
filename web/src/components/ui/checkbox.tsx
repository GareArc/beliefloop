import { Check } from "lucide-react"
import { Checkbox as RadixCheckbox } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export function Checkbox({ className, ...props }: ComponentProps<typeof RadixCheckbox.Root>) {
  return (
    <RadixCheckbox.Root
      data-slot="checkbox"
      className={cn(
        "peer inline-flex size-4 flex-none cursor-pointer items-center justify-center rounded-[4px] border border-hairline-strong bg-card text-primary-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary",
        className,
      )}
      {...props}
    >
      <RadixCheckbox.Indicator data-slot="checkbox-indicator" className="flex items-center justify-center text-current">
        <Check aria-hidden="true" className="size-3 stroke-[2.5]" />
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  )
}
