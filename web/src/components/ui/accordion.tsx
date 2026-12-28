import { ChevronRight } from "lucide-react"
import { Accordion as RadixAccordion } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export function Accordion({ className, ...props }: ComponentProps<typeof RadixAccordion.Root>) {
  return <RadixAccordion.Root data-slot="accordion" className={cn("divide-y divide-hairline-subtle", className)} {...props} />
}

export function AccordionItem({ className, ...props }: ComponentProps<typeof RadixAccordion.Item>) {
  return <RadixAccordion.Item data-slot="accordion-item" className={cn("py-1.5 first:pt-0", className)} {...props} />
}

export function AccordionTrigger({ className, children, ...props }: ComponentProps<typeof RadixAccordion.Trigger>) {
  return (
    <RadixAccordion.Header className="flex">
      <RadixAccordion.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "flex min-h-9 w-full flex-1 cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90",
          className,
        )}
        {...props}
      >
        <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground transition-transform duration-150" />
        <span>{children}</span>
      </RadixAccordion.Trigger>
    </RadixAccordion.Header>
  )
}

export function AccordionContent({ className, children, ...props }: ComponentProps<typeof RadixAccordion.Content>) {
  return (
    <RadixAccordion.Content
      data-slot="accordion-content"
      className={cn("pt-1 pr-2 pb-2 pl-8 text-sm leading-relaxed text-secondary-text", className)}
      {...props}
    >
      {children}
    </RadixAccordion.Content>
  )
}
