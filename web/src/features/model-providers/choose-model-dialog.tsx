import type { ListedModel, ModelProviderView, ModelRole, ModelSettings } from "@beliefloop/contracts/http"
import { Loader2, RefreshCw } from "lucide-react"
import { useMemo, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  changeFor,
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
            `${chosen} is active for ${use.kind === "all" ? "all tasks without a model of their own" : use.roles.map(role => ROLE_LABELS[role].label).join(", ")}`,
          )
          onClose()
        },
      },
    )
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title={`Choose a model of ${provider.label}`}
      description="Choose a model and the tasks that it is for"
      locked={update.isPending}
      className="w-[min(calc(100vw-32px),720px)]"
    >
      <ModalBody className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            data-initial=""
            type="search"
            aria-label="Search models by name or ID"
            placeholder="Search by name or ID, or type an ID"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="min-w-[200px] flex-1 py-2"
          />
          <Select value={order} onValueChange={value => setOrder(value as ModelOrder)}>
            <SelectTrigger aria-label="Order" variant="outline" size="sm" className="w-auto">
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
            {models.length > 0 && <p>These are the models that this version of BeliefLoop knows.</p>}
          </OutcomeNote>
        )}

        <div role="radiogroup" aria-label="Models" className="bl-scroll max-h-[320px] overflow-y-auto rounded-[8px] border border-hairline">
          {list.isLoading && (
            <p className="flex items-center gap-2 px-3.5 py-4 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              Asking {provider.label} for its models…
            </p>
          )}
          {found.slice(0, SHOWN).map(each => (
            <ModelRow
              key={each.id}
              isChosen={chosen === each.id}
              onChoose={() => setChosen(each.id)}
              title={each.name ?? each.id}
              subtitle={each.name ? each.id : null}
            >
              <ModelFacts model={each} />
            </ModelRow>
          ))}
          {found.length > SHOWN && <p className="px-3.5 py-2.5 text-xs text-muted-foreground">{found.length - SHOWN} more. Narrow the search to see them.</p>}
          {isNew && !list.isLoading && (
            <ModelRow
              isChosen={chosen === typed}
              onChoose={() => setChosen(typed)}
              title={`Use the ID “${typed}”`}
              subtitle="Not in the list. Nothing is known about it."
            >
              {null}
            </ModelRow>
          )}
          {!list.isLoading && found.length === 0 && !isNew && (
            <p className="px-3.5 py-4 text-xs text-muted-foreground">{typed ? "No model matches." : "No models to show. Type the ID of one above."}</p>
          )}
        </div>
        {list.data?.isForAccount && <p className="text-xs text-muted-foreground">Only what your account may use, by its settings at {provider.label}.</p>}

        {chosen !== null && !model && <EnteredFacts value={entered} onChange={setEntered} />}

        {chosen !== null && (
          <fieldset className="space-y-2">
            <legend className="pb-1 text-[0.8125rem] font-medium text-foreground">Use it for</legend>
            <Choice name="use" isChecked={use.kind === "all"} onChange={() => setUse({ kind: "all" })} label="All tasks">
              {kept.length > 0
                ? `The default. ${kept.map(({ role }) => ROLE_LABELS[role].label).join(", ")} ${kept.length === 1 ? "keeps its own model" : "keep their own models"}.`
                : "The default for everything."}
            </Choice>
            <Choice name="use" isChecked={use.kind === "some"} onChange={() => setUse({ kind: "some", roles: [] })} label="Only some tasks" />
            {use.kind === "some" && (
              <div className="space-y-1.5 pl-6">
                {settings.roles.map(({ role }) => (
                  <label key={role} className="flex cursor-pointer items-start gap-2 text-xs text-secondary-text">
                    <input
                      type="checkbox"
                      className="mt-0.5 accent-[var(--primary)]"
                      checked={use.roles.includes(role)}
                      onChange={event => setUse({ kind: "some", roles: event.target.checked ? [...use.roles, role] : use.roles.filter(each => each !== role) })}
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
          <Note tone="bad" title={`Not possible for ${namesOf(unsuited)}`}>
            This model lacks what {unsuited.length === 1 ? "this task needs" : "these tasks need"}, such as tools. Choose another model, or only the tasks that
            it can do.
          </Note>
        )}
        {model?.endsOn && (
          <Note tone="unsure" title={`The provider ends this model on ${model.endsOn}`}>
            Calls fail from then on until you choose another one.
          </Note>
        )}
        <ApiErrorBanner error={update.error} />
      </ModalBody>
      <ModalFooter>
        <p className="mr-auto max-w-[360px] text-xs text-muted-foreground">
          Saving runs no model. The next call of these tasks uses it, unless paid calls are paused.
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
  isChosen,
  onChoose,
  title,
  subtitle,
  children,
}: {
  isChosen: boolean
  onChoose: () => void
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
      <input type="radio" name="model" checked={isChosen} onChange={onChoose} className="mt-1 accent-[var(--primary)]" />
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
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-secondary-text">
      <span className={cn(!model.price && "text-muted-foreground")}>
        {priceText(model.price)}
        {model.hasOtherPrices && ", more in some cases"}
      </span>
      <Badge variant="outline">{context ? `${context} context` : "Context unknown"}</Badge>
      {output && <Badge variant="outline">{output} output</Badge>}
      <Badge variant={model.tools === false ? "danger" : "outline"}>{model.tools === null ? "Tools unknown" : model.tools ? "Tools" : "No tools"}</Badge>
      <Badge variant={model.structuredOutput === "none" ? "danger" : "outline"}>
        {model.structuredOutput === null ? "JSON unknown" : { schema: "JSON schema", json: "JSON", none: "No JSON" }[model.structuredOutput]}
      </Badge>
    </span>
  )
}

// Null for what is no number yet.
const number = (text: string) => (/^[1-9]\d{0,8}$/.test(text) ? Number(text) : null)

function EnteredFacts({ value, onChange }: { value: EnteredLimits; onChange: (value: EnteredLimits) => void }) {
  return (
    <details className="rounded-[8px] border border-hairline px-3.5 py-2.5">
      <summary className="cursor-pointer text-xs font-medium text-secondary-text">What do you know about this model? (optional)</summary>
      <div className="grid gap-3 pt-3 sm:grid-cols-3">
        <Field label="Context, in tokens" htmlFor="model-context">
          <Input
            id="model-context"
            inputMode="numeric"
            value={value.contextLength ?? ""}
            onChange={event => onChange({ ...value, contextLength: number(event.target.value) })}
          />
        </Field>
        <Field label="Longest output, in tokens" htmlFor="model-output">
          <Input
            id="model-output"
            inputMode="numeric"
            value={value.maxOutputTokens ?? ""}
            onChange={event => onChange({ ...value, maxOutputTokens: number(event.target.value) })}
          />
        </Field>
        <Field label="Can call tools" htmlFor="model-tools">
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
      </div>
    </details>
  )
}

function Choice({
  name,
  isChecked,
  onChange,
  label,
  children,
}: {
  name: string
  isChecked: boolean
  onChange: () => void
  label: string
  children?: React.ReactNode
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-xs text-secondary-text">
      <input type="radio" name={name} checked={isChecked} onChange={onChange} className="mt-0.5 accent-[var(--primary)]" />
      <span>
        <strong className="font-medium text-foreground">{label}</strong>
        {children && <span className="block text-muted-foreground">{children}</span>}
      </span>
    </label>
  )
}
