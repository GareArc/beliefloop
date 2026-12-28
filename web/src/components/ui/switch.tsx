import { Switch as RadixSwitch } from "radix-ui"
import { cn } from "@/lib/utils"

export type SwitchProps = {
  id?: string
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}

export function Switch({ id, label, checked, onCheckedChange, disabled = false, className }: SwitchProps) {
  return (
    <RadixSwitch.Root
      id={id}
      aria-label={label}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className={cn(
        "relative inline-flex h-[19px] w-8 flex-none cursor-pointer items-center rounded-full bg-icon p-0.5 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-default disabled:opacity-50 data-[state=checked]:bg-primary",
        className,
      )}
    >
      <RadixSwitch.Thumb className="block size-[15px] rounded-full bg-white shadow-xs transition-transform duration-150 data-[state=checked]:translate-x-[13px]" />
    </RadixSwitch.Root>
  )
}
