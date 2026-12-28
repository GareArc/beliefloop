import { Collapsible as RadixCollapsible } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export function Collapsible({ className, ...props }: ComponentProps<typeof RadixCollapsible.Root>) {
  return <RadixCollapsible.Root data-slot="collapsible" className={cn(className)} {...props} />
}

export function CollapsibleTrigger({ className, ...props }: ComponentProps<typeof RadixCollapsible.Trigger>) {
  return <RadixCollapsible.Trigger data-slot="collapsible-trigger" className={cn(className)} {...props} />
}

export function CollapsibleContent({ className, ...props }: ComponentProps<typeof RadixCollapsible.Content>) {
  return <RadixCollapsible.Content data-slot="collapsible-content" className={cn(className)} {...props} />
}
