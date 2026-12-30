import { Check, type LucideIcon } from "lucide-react"
import { DropdownMenu as RadixDropdown } from "radix-ui"
import type { ReactNode } from "react"
import { Tooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export type DropdownProps = {
  trigger: ReactNode
  triggerTooltip?: string
  triggerTooltipSide?: "top" | "right" | "bottom" | "left"
  children: ReactNode
  align?: "start" | "center" | "end"
  side?: "top" | "right" | "bottom" | "left"
  className?: string
}

export function Dropdown({ trigger, triggerTooltip, triggerTooltipSide = "top", children, align = "start", side = "bottom", className }: DropdownProps) {
  const triggerNode = <RadixDropdown.Trigger asChild>{trigger}</RadixDropdown.Trigger>

  return (
    <RadixDropdown.Root modal={false}>
      {triggerTooltip ? (
        <Tooltip content={triggerTooltip} side={triggerTooltipSide}>
          {triggerNode}
        </Tooltip>
      ) : (
        triggerNode
      )}
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          data-slot="dropdown-menu-content"
          sideOffset={5}
          align={align}
          side={side}
          collisionPadding={8}
          className={cn(
            "bl-scroll z-120 max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] min-w-[200px] max-w-[min(360px,calc(100vw-16px))] overflow-y-auto rounded-[10px] border border-hairline-subtle bg-card p-1.5 text-[0.8125rem] text-foreground shadow-[var(--shadow-float)] animate-[bl-appear_var(--motion)_ease-out]",
            className,
          )}
        >
          {children}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}

export type DropdownItemProps = {
  icon?: LucideIcon
  iconClassName?: string
  active?: boolean
  danger?: boolean
  disabled?: boolean
  asChild?: boolean
  // What choosing it does, if its name does not say it.
  hint?: string
  onSelect?: () => void
  children: ReactNode
}

const ITEM_CLASS =
  "flex min-h-[34px] cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-1.5 outline-none select-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-hover"

export function DropdownItem({
  icon: Icon,
  iconClassName,
  active = false,
  danger = false,
  disabled = false,
  asChild = false,
  hint,
  onSelect,
  children,
}: DropdownItemProps) {
  if (asChild) {
    return (
      <RadixDropdown.Item asChild disabled={disabled} onSelect={onSelect} className={cn(ITEM_CLASS, danger && "text-destructive")}>
        {children}
      </RadixDropdown.Item>
    )
  }

  return (
    <RadixDropdown.Item disabled={disabled} onSelect={onSelect} className={cn(ITEM_CLASS, danger && "text-destructive")}>
      {Icon && (
        <Icon aria-hidden="true" className={cn("size-4 flex-none text-muted-foreground", danger && "text-destructive", iconClassName)} strokeWidth={1.8} />
      )}
      {hint ? (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span>{children}</span>
          <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      )}
      {active && <Check aria-hidden="true" className="size-4 flex-none text-purple" strokeWidth={2} />}
    </RadixDropdown.Item>
  )
}

export function DropdownRadioGroup({ value, onValueChange, children }: { value: string; onValueChange: (value: string) => void; children: ReactNode }) {
  return (
    <RadixDropdown.RadioGroup value={value} onValueChange={onValueChange}>
      {children}
    </RadixDropdown.RadioGroup>
  )
}

export function DropdownRadioItem({
  value,
  icon: Icon,
  iconClassName,
  disabled = false,
  children,
}: {
  value: string
  icon?: LucideIcon
  iconClassName?: string
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <RadixDropdown.RadioItem value={value} disabled={disabled} className={ITEM_CLASS}>
      {Icon && <Icon aria-hidden="true" className={cn("size-4 flex-none text-muted-foreground", iconClassName)} strokeWidth={1.8} />}
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      <RadixDropdown.ItemIndicator className="flex-none text-purple">
        <Check aria-hidden="true" className="size-4" strokeWidth={2} />
      </RadixDropdown.ItemIndicator>
    </RadixDropdown.RadioItem>
  )
}

export function DropdownLabel({ className, children }: { className?: string; children: ReactNode }) {
  return <RadixDropdown.Label className={cn("px-2.5 py-1.5 text-xs text-muted-foreground", className)}>{children}</RadixDropdown.Label>
}

export function DropdownSeparator() {
  return <RadixDropdown.Separator className="my-1.5 h-px bg-hairline-subtle" />
}

export function DropdownSwitchItem({
  icon: Icon,
  label,
  hint,
  checked,
  disabled = false,
  onCheckedChange,
}: {
  icon?: LucideIcon
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <RadixDropdown.CheckboxItem
      checked={checked}
      disabled={disabled}
      onCheckedChange={value => onCheckedChange(Boolean(value))}
      onSelect={event => event.preventDefault()}
      className={ITEM_CLASS}
    >
      {Icon && <Icon aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span>{label}</span>
        {hint && <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span>}
      </span>
      <span
        aria-hidden="true"
        data-state={checked ? "checked" : "unchecked"}
        className={cn(
          "relative inline-flex h-[19px] w-8 flex-none items-center rounded-full p-0.5 transition-colors duration-150",
          checked ? "bg-primary" : "bg-icon",
        )}
      >
        <span className={cn("block size-[15px] rounded-full bg-white shadow-xs transition-transform duration-150", checked && "translate-x-[13px]")} />
      </span>
    </RadixDropdown.CheckboxItem>
  )
}
