import type { IngestionProgress } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { Coins, Info } from "lucide-react"
import type { ReactNode } from "react"
import { ErrorText, Field, Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { blockerOf, dayOf, HISTORY_CHOICES, type HistoryChoice, type ScopeDraft } from "@/features/sources/source-scope"

export function HistoryFields({
  scope,
  now,
  error,
  disabled = false,
  withFuture = true,
  onChange,
}: {
  scope: ScopeDraft
  now: number
  error?: string | null
  disabled?: boolean
  // Whether nothing of the past is a choice.
  withFuture?: boolean
  onChange: (scope: ScopeDraft) => void
}) {
  const today = dayOf(now)
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-foreground">{withFuture ? "Initial scope" : "Period"}</legend>
      <RadioGroup
        aria-label={withFuture ? "Initial scope" : "Period"}
        value={scope.choice}
        disabled={disabled}
        onValueChange={choice => onChange({ ...scope, choice: choice as HistoryChoice })}
        className="gap-1.5"
      >
        {HISTORY_CHOICES.filter(({ id }) => withFuture || id !== "future").map(({ id, label }) => (
          <div key={id} className="flex items-center gap-2 text-sm text-secondary-text">
            <RadioGroupItem id={`scope-${id}`} value={id} aria-label={label} />
            <label htmlFor={`scope-${id}`} className="cursor-pointer">
              {label}
            </label>
          </div>
        ))}
      </RadioGroup>
      {scope.choice === "custom" && (
        <div className="grid grid-cols-2 gap-3 pt-1">
          <Field label="First day" htmlFor="scope-first" required>
            <Input
              id="scope-first"
              type="date"
              value={scope.from}
              max={today}
              disabled={disabled}
              onChange={event => onChange({ ...scope, from: event.target.value })}
            />
          </Field>
          <Field label="Last day" htmlFor="scope-last" hint="Empty means until now.">
            <Input
              id="scope-last"
              type="date"
              value={scope.to}
              min={scope.from || undefined}
              max={today}
              disabled={disabled}
              onChange={event => onChange({ ...scope, to: event.target.value })}
            />
          </Field>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </fieldset>
  )
}

// What a person confirms, in one line for each source.
export function ScopeReview({
  source,
  scope,
  following,
  scopeLabel = "Initial scope",
}: {
  source: ReactNode
  scope: ReactNode
  following: ReactNode
  scopeLabel?: string
}) {
  return (
    <table aria-label="Review" className="w-full border-collapse overflow-hidden rounded-[8px] bg-inset/60 text-left text-xs">
      <thead>
        <tr className="border-b border-hairline-subtle text-[11px] font-semibold text-muted-foreground">
          <th scope="col" className="px-3 py-2">
            Source
          </th>
          <th scope="col" className="px-3 py-2">
            {scopeLabel}
          </th>
          <th scope="col" className="px-3 py-2">
            Continuing sync
          </th>
        </tr>
      </thead>
      <tbody>
        <tr className="align-top text-foreground">
          <td className="px-3 py-2 font-mono break-words">{source}</td>
          <td className="px-3 py-2">{scope}</td>
          <td className="px-3 py-2">{following}</td>
        </tr>
      </tbody>
    </table>
  )
}

// Whether confirming can cost something now. Reading a preview never does.
export function CostNote({ progress, item }: { progress?: Pick<IngestionProgress, "paidCalls" | "isModelReady">; item: string }) {
  const blocker = progress && blockerOf(progress)
  return (
    <p className="flex items-start gap-2 text-xs leading-relaxed text-secondary-text">
      <Coins aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-muted-foreground" />
      <span>
        {item} is read with a paid model call. {blocker ? `${blocker.text} Confirming does not start paid calls.` : "Reading starts soon after you confirm."}
      </span>
    </p>
  )
}

export function BlockerNote({ progress, canManage }: { progress?: Pick<IngestionProgress, "paidCalls" | "isModelReady">; canManage: boolean }) {
  const blocker = progress && blockerOf(progress)
  if (!blocker) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-[8px] bg-inset px-3 py-2 text-xs text-secondary-text">
      <Info aria-hidden="true" className="size-3.5 flex-none text-warning" />
      <span>{blocker.text}</span>
      {canManage && (
        <Link to="/settings/$section" params={{ section: blocker.section }} className="ml-auto font-medium text-purple hover:underline">
          {blocker.action}
        </Link>
      )}
    </div>
  )
}
