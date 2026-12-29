import type { ListedModel, ModelProviderView, ModelRole, ModelSettings } from "@beliefloop/contracts/http"
import { ArrowLeftRight, ArrowUpFromLine, Braces, ChevronRight, Coins, Loader2, RefreshCw, Wrench } from "lucide-react"
import { useMemo, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip } from "@/components/ui/tooltip"
import {
  changeFor,
  compactPriceText,
  type EnteredLimits,
  findModels,
  keptRoles,
  type ModelOrder,
  type ModelUse,
  priceText,
  ROLE_LABELS,
  rolesOf,
  tokensText,
  TOOL_ROLES,
} from "@/features/model-providers/model-choice"
import { Note, OutcomeNote } from "@/features/model-providers/outcome-note"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

// Rows above this number are left out until the search is narrower.
const SHOWN = 100
const NOTHING_ENTERED: EnteredLimits = { contextLength: null, maxOutputTokens: null, tools: null, structuredOutput: null }

// Search, look at prices, choose, decide for which tasks. Opening and choosing cost nothing.
export function ChooseModelDialog({ settings, provider, onClose }: { settings: ModelSettings; provider: ModelProviderView; onClose: () => void }) {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const [isFresh, setFresh] = useState(false)
  const [search, setSearch] = useState("")
  const [order, setOrder] = useState<ModelOrder>("name")
  const [chosen, setChosen] = useState<string | null>(null)
  const [entered, setEntered] = useState<EnteredLimits>(NOTHING_ENTERED)
  const [use, setUse] = useState<ModelUse>({ kind: "all" })
  const list = useApiQuery("listProviderModels", { params: { provider: provider.name }, query: isFresh ? { refresh: true } : {} }, { poll: false })
  const update = useApiMutation("updateModelSettings")

  const models = useMemo(() => list.data?.models ?? [], [list.data])
  const found = useMemo(() => findModels(models, search, order), [models, search, order])
  const typed = search.trim()
  const isNew = typed !== "" && !/\s/.test(typed) && !models.some(({ id }) => id === typed)
  const model = models.find(({ id }) => id === chosen)
  const roles = rolesOf(settings, use)
  const kept = keptRoles(settings)
  const unsuited = roles.filter(role => (model ? model.unsuitableFor.includes(role) : entered.tools === false && TOOL_ROLES.has(role)))
  const canSave = chosen !== null && unsuited.length === 0 && (use.kind === "all" || use.roles.length > 0)
  const hasEntered = Object.values(entered).some(value => value !== null)

  const refresh = () => {
    if (isFresh) void list.refetch()
    else setFresh(true)
  }

  const save = () => {
    if (chosen === null) return
    const change = changeFor(settings, provider.name, chosen, use, !model && hasEntered ? entered : undefined)
    update.mutate(
      { body: { expectedVersion: settings.version, ...change } },
      {
        onSuccess: () => {
          showToast(
            `${chosen} is now active for ${use.kind === "all" ? "all tasks using the default model" : use.roles.map(role => ROLE_LABELS[role].label).join(", ")}`,
          )
          onClose()
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title={`Choose a model from ${provider.label}`}
      description="Select a model and the tasks that should use it"
      locked={update.isPending}
      className="w-[min(calc(100vw-32px),720px)]"
    >
      <ModalBody className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            data-initial=""
            type="search"
            aria-label="Search models by name or ID"
            placeholder="Search by name or ID, or type a custom ID"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="min-w-[200px] flex-1 py-2"
          />
          <Select value={order} onValueChange={value => setOrder(value as ModelOrder)}>
            <SelectTrigger aria-label="Sort order" variant="outline" size="sm" className="w-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="name">By name</SelectItem>
              <SelectItem value="price">Cheapest first</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={refresh} disabled={list.isFetching}>
            <RefreshCw aria-hidden="true" className={cn("size-3.5", list.isFetching && "animate-spin")} />
            Refresh
          </Button>
        </div>

        <ApiErrorBanner error={list.error} onRetry={() => void list.refetch()} />
        {list.data && list.data.outcome !== "listed" && (
          <OutcomeNote outcome={list.data.outcome} isKeyValid={list.data.isKeyValid}>
            {models.length > 0 && <p>Showing models built into this version of BeliefLoop.</p>}
          </OutcomeNote>
        )}

        <RadioGroup
          value={chosen ?? ""}
          onValueChange={value => setChosen(value || null)}
          aria-label="Models"
          className="bl-scroll max-h-[320px] overflow-y-auto rounded-[8px] border border-hairline"
        >
          {list.isLoading && (
            <p className="flex items-center gap-2 px-3.5 py-4 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              Loading models from {provider.label}…
            </p>
          )}
          {found.slice(0, SHOWN).map(each => (
            <ModelRow key={each.id} value={each.id} isChosen={chosen === each.id} title={each.name ?? each.id} subtitle={each.name ? each.id : null}>
              <ModelFacts model={each} />
            </ModelRow>
          ))}
          {found.length > SHOWN && <p className="px-3.5 py-2.5 text-xs text-muted-foreground">{found.length - SHOWN} more. Narrow your search to see them.</p>}
          {isNew && !list.isLoading && (
            <ModelRow
              value={typed}
              isChosen={chosen === typed}
              title={`Use custom model ID “${typed}”`}
              subtitle="Not in provider list. Capabilities and pricing are unknown."
            >
              {null}
            </ModelRow>
          )}
          {!list.isLoading && found.length === 0 && !isNew && (
            <p className="px-3.5 py-4 text-xs text-muted-foreground">{typed ? "No matching models." : "No models available. Type a model ID above."}</p>
          )}
        </RadioGroup>
        {list.data?.isForAccount && <p className="text-xs text-muted-foreground">Only models enabled for your {provider.label} account are shown.</p>}

        {chosen !== null && !model && <EnteredFacts value={entered} onChange={setEntered} />}

        {chosen !== null && (
          <fieldset className="space-y-2">
            <legend className="pb-1 text-[0.8125rem] font-medium text-foreground">Assign to</legend>
            <RadioGroup
              value={use.kind}
              onValueChange={value => setUse(value === "all" ? { kind: "all" } : { kind: "some", roles: use.kind === "some" ? use.roles : [] })}
              className="gap-2"
            >
              <Choice value="all" label="All tasks (default)">
                {kept.length > 0
                  ? `Sets the default model. ${kept.map(({ role }) => ROLE_LABELS[role].label).join(", ")} ${kept.length === 1 ? "keeps its dedicated model" : "keep their dedicated models"}.`
                  : "Sets the default model for all tasks."}
              </Choice>
              <Choice value="some" label="Specific tasks only" />
            </RadioGroup>
            {use.kind === "some" && (
              <div className="space-y-1.5 pl-6">
                {settings.roles.map(({ role }) => (
                  <label key={role} htmlFor={`choose-model-role-${role}`} className="flex cursor-pointer items-start gap-2 text-xs text-secondary-text">
                    <Checkbox
                      id={`choose-model-role-${role}`}
                      className="mt-0.5"
                      checked={use.roles.includes(role)}
                      onCheckedChange={checked =>
                        setUse({ kind: "some", roles: checked === true ? [...use.roles, role] : use.roles.filter(each => each !== role) })
                      }
                    />
                    <span>
                      <strong className="font-medium text-foreground">{ROLE_LABELS[role].label}</strong> · {ROLE_LABELS[role].task}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        )}

        {unsuited.length > 0 && (
          <Note tone="bad" title={`Not compatible with ${namesOf(unsuited)}`}>
            This model lacks capabilities required by {unsuited.length === 1 ? "this task" : "these tasks"} (such as tool calling). Choose another model, or
            select only compatible tasks.
          </Note>
        )}
        {model?.endsOn && (
          <Note tone="unsure" title={`Scheduled for retirement on ${model.endsOn}`}>
            Requests will fail after this date unless you switch to another model.
          </Note>
        )}
      </ModalBody>
      <ModalFooter>
        <p className="mr-auto max-w-[360px] text-xs text-muted-foreground">
          Saving does not run any model calls. Selected tasks will use this model on their next run.
        </p>
        <Button disabled={!canSave || update.isPending} onClick={save}>
          {update.isPending ? "Saving…" : "Save and activate"}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

const namesOf = (roles: ModelRole[]) => roles.map(role => ROLE_LABELS[role].label).join(", ")

function ModelRow({
  value,
  isChosen,
  title,
  subtitle,
  children,
}: {
  value: string
  isChosen: boolean
  title: string
  subtitle: string | null
  children: React.ReactNode
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-2.5 border-b border-hairline-subtle px-3.5 py-2.5 last:border-b-0 hover:bg-hover has-focus-visible:bg-hover",
        isChosen && "bg-selected hover:bg-selected",
      )}
    >
      <RadioGroupItem value={value} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <strong className="text-sm font-medium text-foreground">{title}</strong>
          {subtitle && <span className="font-mono text-[11px] break-all text-muted-foreground">{subtitle}</span>}
        </span>
        {children}
      </span>
    </label>
  )
}

export function ModelFacts({
  model,
}: {
  model: Pick<ListedModel, "contextLength" | "maxOutputTokens" | "tools" | "structuredOutput" | "price" | "hasOtherPrices">
}) {
  const [context, output] = [tokensText(model.contextLength), tokensText(model.maxOutputTokens)]
  const isFree = model.price !== null && model.price.inputUsdPerMillion === 0 && model.price.outputUsdPerMillion === 0
  const priceTooltip = `${priceText(model.price)}${model.hasOtherPrices ? " (+ extra fees)" : ""}`
  const structuredTooltip =
    model.structuredOutput === null
      ? "Structured output support unknown"
      : {
          schema: "Supports JSON schema",
          json: "Supports JSON mode",
          none: "Does not support structured output",
        }[model.structuredOutput]

  return (
    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-secondary-text">
      <Tooltip content={priceTooltip}>
        <span
          className={cn(
            "inline-flex items-center gap-1 tabular-nums",
            !model.price ? "text-muted-foreground/70" : isFree ? "font-medium text-green" : "text-secondary-text",
          )}
        >
          <Coins aria-hidden="true" className="size-3.5 flex-none" />
          <span>{compactPriceText(model.price)}</span>
        </span>
      </Tooltip>

      <Tooltip content={context ? `Context window: ${context} tokens` : "Context window unknown"}>
        <span className={cn("inline-flex items-center gap-1 tabular-nums", context ? "text-secondary-text" : "text-muted-foreground/60")}>
          <ArrowLeftRight aria-hidden="true" className="size-3.5 flex-none" />
          <span>{context ?? "—"}</span>
        </span>
      </Tooltip>

      {output && (
        <Tooltip content={`Max output: ${output} tokens`}>
          <span className="inline-flex items-center gap-1 text-secondary-text tabular-nums">
            <ArrowUpFromLine aria-hidden="true" className="size-3.5 flex-none" />
            <span>{output}</span>
          </span>
        </Tooltip>
      )}

      {model.tools === false ? (
        <Tooltip content="Does not support tool calling">
          <span className="inline-flex items-center gap-1 rounded-[5px] bg-red-bg px-1.5 py-0.5 text-[11px] font-medium text-destructive">
            <Wrench aria-hidden="true" className="size-3 flex-none" />
            <span>No tools</span>
          </span>
        </Tooltip>
      ) : (
        <Tooltip content={model.tools ? "Supports tool calling" : "Tool calling support unknown"}>
          <span
            aria-label={model.tools ? "Supports tool calling" : "Tool calling support unknown"}
            className={cn(
              "inline-flex size-5 items-center justify-center rounded-[5px]",
              model.tools ? "bg-inset text-secondary-text" : "text-muted-foreground/45",
            )}
          >
            <Wrench aria-hidden="true" className="size-3.5" />
          </span>
        </Tooltip>
      )}

      {model.structuredOutput === "none" ? (
        <Tooltip content={structuredTooltip}>
          <span className="inline-flex items-center gap-1 rounded-[5px] bg-red-bg px-1.5 py-0.5 text-[11px] font-medium text-destructive">
            <Braces aria-hidden="true" className="size-3 flex-none" />
            <span>No JSON</span>
          </span>
        </Tooltip>
      ) : (
        <Tooltip content={structuredTooltip}>
          <span
            aria-label={structuredTooltip}
            className={cn(
              "inline-flex size-5 items-center justify-center rounded-[5px]",
              model.structuredOutput !== null ? "bg-inset text-secondary-text" : "text-muted-foreground/45",
            )}
          >
            <Braces aria-hidden="true" className="size-3.5" />
          </span>
        </Tooltip>
      )}
    </span>
  )
}

// Null for what is no number yet.
const number = (text: string) => (/^[1-9]\d{0,8}$/.test(text) ? Number(text) : null)

function EnteredFacts({ value, onChange }: { value: EnteredLimits; onChange: (value: EnteredLimits) => void }) {
  return (
    <Collapsible className="rounded-[8px] border border-hairline px-3.5 py-2.5">
      <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-secondary-text hover:text-foreground [&[data-state=open]>svg]:rotate-90">
        <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground transition-transform duration-150" />
        <span>Model capabilities (optional)</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-3 pt-3 sm:grid-cols-3">
        <Field label="Context length (tokens)" htmlFor="model-context">
          <Input
            id="model-context"
            inputMode="numeric"
            value={value.contextLength ?? ""}
            onChange={event => onChange({ ...value, contextLength: number(event.target.value) })}
          />
        </Field>
        <Field label="Max output (tokens)" htmlFor="model-output">
          <Input
            id="model-output"
            inputMode="numeric"
            value={value.maxOutputTokens ?? ""}
            onChange={event => onChange({ ...value, maxOutputTokens: number(event.target.value) })}
          />
        </Field>
        <Field label="Supports tools" htmlFor="model-tools">
          <Select
            value={value.tools === null ? "unknown" : value.tools ? "yes" : "no"}
            onValueChange={text => onChange({ ...value, tools: text === "unknown" ? null : text === "yes" })}
          >
            <SelectTrigger id="model-tools">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="unknown">Not sure</SelectItem>
              <SelectItem value="yes">Yes</SelectItem>
              <SelectItem value="no">No</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </CollapsibleContent>
    </Collapsible>
  )
}

function Choice({ value, label, children }: { value: string; label: string; children?: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-xs text-secondary-text">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span>
        <strong className="font-medium text-foreground">{label}</strong>
        {children && <span className="block text-muted-foreground">{children}</span>}
      </span>
    </label>
  )
}
