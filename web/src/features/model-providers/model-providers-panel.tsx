import { type ModelProviderCheck, type ModelProviderView, type ModelRole, type ModelSettings, WAITING_FOR_START } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { AlertTriangle, ArrowRight, KeyRound, Loader2, MoreHorizontal, PlugZap, Plus, Search as SearchIcon, SlidersHorizontal, Trash2 } from "lucide-react"
import { type ReactNode, useState } from "react"
import { uniqueBy, useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dropdown, DropdownItem, DropdownSeparator } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip } from "@/components/ui/tooltip"
import { AddProviderDialog } from "@/features/model-providers/add-provider-dialog"
import { ChooseModelDialog, ModelFacts } from "@/features/model-providers/choose-model-dialog"
import { ChooseSearchModelDialog } from "@/features/model-providers/choose-search-model-dialog"
import {
  hasTaskModel,
  isDefaultAt,
  isPaidSearch,
  isSearchAt,
  isWaitingForStart,
  NOTICE_LABELS,
  PROBLEM_LABELS,
  removalOf,
  ROLE_LABELS,
  usersOf,
} from "@/features/model-providers/model-choice"
import { Note, OutcomeNote } from "@/features/model-providers/outcome-note"
import { ReadOnlyEncryptionBanner, SettingsGroup } from "@/features/settings/settings-shared"
import { useUiStore } from "@/store/ui"

// Which providers there are, which model each task has, and whether paid work runs. It holds the whole way from a key to an
// active model, so it can stand on any page that an Admin sees.
export function ModelProvidersPanel() {
  const settingsQuery = useApiQuery("getModelSettings")
  const [isAdding, setAdding] = useState(false)
  const [choosingAt, setChoosingAt] = useState<string | null>(null)
  const settings = settingsQuery.data

  if (!settings) {
    if (settingsQuery.error) return <ApiErrorBanner error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />
    return (
      <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        Loading model settings…
      </p>
    )
  }
  const choosing = settings.providers.find(({ name }) => name === choosingAt)

  return (
    <div className="flex flex-col gap-6">
      {!settings.canChange && <ReadOnlyEncryptionBanner />}
      <PaidWork settings={settings} />

      <SettingsGroup
        title="Providers"
        action={
          settings.canChange && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden="true" className="size-3.5" />
              Add provider
            </Button>
          )
        }
      >
        <div className="divide-y divide-hairline-subtle">
          {settings.providers.map(provider => (
            <ProviderRow key={provider.name} settings={settings} provider={provider} onChooseModel={() => setChoosingAt(provider.name)} />
          ))}
        </div>
      </SettingsGroup>

      <Roles settings={settings} />
      <Search settings={settings} />

      {isAdding && (
        <AddProviderDialog
          settings={settings}
          onClose={() => setAdding(false)}
          onChooseModel={provider => {
            setAdding(false)
            setChoosingAt(provider)
          }}
        />
      )}
      {choosing && <ChooseModelDialog settings={settings} provider={choosing} onClose={() => setChoosingAt(null)} />}
    </div>
  )
}

// A model that is ready is no permission to pay. First-time start lives here; daily pause/resume lives in Runtime settings.
function PaidWork({ settings }: { settings: ModelSettings }) {
  const { data } = useApiQuery("getRuntime")
  const resume = useApiMutation("resumePaidCalls")
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const [isAsking, setAsking] = useState(false)
  if (!data || !data.paidCalls.isPaused) return null

  const isWaiting = isWaitingForStart(data.paidCalls, WAITING_FOR_START)
  if (!isWaiting) {
    return (
      <Note tone="unsure" title="Paid model calls are paused">
        <p>{data.paidCalls.reason ?? "Paid calls were paused."} Changing models will not resume them automatically.</p>
        <Button variant="outline" size="sm" className="mt-2" asChild>
          <Link to="/settings/$section" params={{ section: "runtime" }}>
            <span>Manage in Runtime</span>
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        </Button>
      </Note>
    )
  }

  const hasTasks = hasTaskModel(settings)
  const isReady = hasTasks || isPaidSearch(settings)
  return (
    <>
      <Note tone="unsure" title="Paid model calls have not started">
        <p>
          {!isReady
            ? "No model is ready yet. Choose a model first, then start paid work."
            : "A model is ready, but nothing has been sent yet. Queued items will wait until you start."}
        </p>
        <Button size="sm" className="mt-2" disabled={!isReady || resume.isPending} onClick={() => setAsking(true)}>
          Start paid work…
        </Button>
      </Note>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setAsking}
        title="Start paid work?"
        description={`${
          hasTasks
            ? "BeliefLoop will send queued documents, pull requests, conclusions, and questions to the configured models and continue processing automatically."
            : "BeliefLoop will send existing Beliefs, new Beliefs, and search queries to the selected search model."
        } Providers charge per usage. You can pause paid calls at any time in Runtime settings.`}
        confirmLabel={resume.isPending ? "Starting…" : "Start"}
        pending={resume.isPending}
        onConfirm={() =>
          resume.mutate(
            { body: {} },
            {
              onSuccess: () => {
                setAsking(false)
                showToast("Paid model calls started")
              },
              onError: error => showErrorToast(error),
            },
          )
        }
      />
    </>
  )
}

function ProviderRow({ settings, provider, onChooseModel }: { settings: ModelSettings; provider: ModelProviderView; onChooseModel: () => void }) {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const test = useApiMutation("testModelProvider")
  const credential = useApiMutation("setModelCredential")
  const update = useApiMutation("updateModelSettings")
  const [check, setCheck] = useState<ModelProviderCheck | null>(null)
  const [isEditing, setEditing] = useState(false)
  const [key, setKey] = useState("")
  const [asking, setAsking] = useState<"clear" | "remove" | null>(null)

  const { name, label, credential: stored } = provider
  const users = usersOf(settings, name)
  const isSearch = isSearchAt(settings, name)
  const isInUse = users.length > 0 || isDefaultAt(settings, name) || isSearch
  // This server itself, which has no address and no key.
  const isServer = provider.baseUrl === null
  const isReady = stored.isSet && stored.isReadable ? true : !provider.needsKey && !stored.isSet
  // Two profiles can hold one model, with other settings.
  const profiles = uniqueBy(
    settings.profiles.filter(profile => profile.provider === name),
    ({ model }) => model,
  )
  const gone = check?.profiles.filter(({ isListed }) => isListed === false) ?? []

  const runTest = () =>
    test.mutate(
      { params: { provider: name }, body: {} },
      {
        onSuccess: setCheck,
        onError: error => showErrorToast(error),
      },
    )

  const saveKey = () =>
    credential.mutate(
      { params: { provider: name }, body: { expectedVersion: settings.version, credential: { action: "replace", value: key.trim() } } },
      {
        onSuccess: () => {
          setKey("")
          // The mutation remembers what it sent.
          credential.reset()
          setEditing(false)
          setCheck(null)
          showToast(`Saved API key for ${label}`)
        },
        onError: error => showErrorToast(error),
      },
    )
  const confirm = () => {
    const done = {
      onSuccess: () => {
        setAsking(null)
        setCheck(null)
        showToast(asking === "remove" ? `Removed ${label}` : `Cleared API key for ${label}`)
      },
      onError: (error: unknown) => {
        setAsking(null)
        showErrorToast(error)
      },
    }
    if (asking === "remove") update.mutate({ body: { expectedVersion: settings.version, ...removalOf(settings, name) } }, done)
    else credential.mutate({ params: { provider: name }, body: { expectedVersion: settings.version, credential: { action: "clear" } } }, done)
  }

  const canChooseModel = provider.modelTypes.includes("generation")
  const primaryAction: "set-key" | "choose-model" | "test" | null = isServer
    ? null
    : settings.canChange && !isReady
      ? "set-key"
      : settings.canChange && canChooseModel
        ? "choose-model"
        : "test"
  const canRemove = settings.canChange && provider.origin === "added" && !isInUse
  const canClearKey = settings.canChange && !canRemove && stored.isSet
  const showMenuTest = !isServer && primaryAction !== "test"
  const showMenuKey = !isServer && settings.canChange && primaryAction !== "set-key"
  const showMenuChoose = !isServer && settings.canChange && canChooseModel && primaryAction !== "choose-model"
  const hasMenuItems = showMenuTest || showMenuKey || showMenuChoose || canRemove || canClearKey

  return (
    <div data-provider={name} className="flex flex-col gap-2.5 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-[200px] flex-1 space-y-0.5">
          <p className="flex flex-wrap items-center gap-2">
            <strong className="text-sm font-medium text-foreground">{label}</strong>
            {label !== name && <span className="font-mono text-[11px] text-muted-foreground">{name}</span>}
            <Badge variant={isReady ? "success" : "warning"}>
              {stored.isSet ? (stored.isReadable ? "Key stored" : "Key unreadable") : provider.needsKey ? "No key" : "No key needed"}
            </Badge>
          </p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">{provider.baseUrl ?? "Runs on this server (free)"}</p>
        </div>
        {!isServer && (
          <div className="flex items-center gap-1">
            {primaryAction === "set-key" && (
              <Button variant="outline" size="sm" onClick={() => setEditing(!isEditing)} aria-expanded={isEditing}>
                Set API key
              </Button>
            )}
            {primaryAction === "choose-model" && (
              <Button variant="outline" size="sm" disabled={!isReady} onClick={onChooseModel}>
                Choose model
              </Button>
            )}
            {primaryAction === "test" && (
              <Button variant="outline" size="sm" disabled={test.isPending || !isReady} onClick={runTest}>
                {test.isPending && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
                Test connection
              </Button>
            )}
            {hasMenuItems && (
              <Dropdown
                align="end"
                trigger={
                  <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${label}`}>
                    <MoreHorizontal aria-hidden="true" className="size-4" />
                  </Button>
                }
              >
                {primaryAction !== "test" && (
                  <DropdownItem icon={PlugZap} disabled={test.isPending || !isReady} onSelect={runTest}>
                    {test.isPending ? "Testing connection…" : "Test connection"}
                  </DropdownItem>
                )}
                {settings.canChange && primaryAction !== "set-key" && (
                  <DropdownItem icon={KeyRound} onSelect={() => setEditing(prev => !prev)}>
                    {stored.isSet ? "Replace API key" : "Set API key"}
                  </DropdownItem>
                )}
                {settings.canChange && canChooseModel && primaryAction !== "choose-model" && (
                  <DropdownItem icon={SlidersHorizontal} disabled={!isReady} onSelect={onChooseModel}>
                    Choose model
                  </DropdownItem>
                )}
                {(canRemove || canClearKey) && (
                  <>
                    <DropdownSeparator />
                    {canRemove ? (
                      <DropdownItem icon={Trash2} danger onSelect={() => setAsking("remove")}>
                        Remove provider
                      </DropdownItem>
                    ) : (
                      <DropdownItem icon={Trash2} danger onSelect={() => setAsking("clear")}>
                        Clear API key
                      </DropdownItem>
                    )}
                  </>
                )}
              </Dropdown>
            )}
          </div>
        )}
      </div>

      {test.isPending && primaryAction !== "test" && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
          <span>Testing connection to {label}…</span>
        </p>
      )}

      {isEditing && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={event => {
            event.preventDefault()
            if (key.trim()) saveKey()
          }}
        >
          <Input
            type="password"
            autoComplete="new-password"
            aria-label={`API key for ${label}`}
            placeholder="Paste API key"
            value={key}
            onChange={event => setKey(event.target.value)}
            disabled={credential.isPending}
            className="min-w-[220px] flex-1 py-2"
          />
          <Button type="submit" size="sm" disabled={!key.trim() || credential.isPending}>
            {credential.isPending ? "Saving…" : "Save key"}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={credential.isPending} onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      )}

      {check && <OutcomeNote outcome={check.outcome} isKeyValid={check.isKeyValid} />}
      {gone.length > 0 && (
        <Note tone="unsure" title={`No longer offered: ${gone.map(({ model }) => model).join(", ")}`}>
          This model was discontinued or is no longer available to your account. It remains selected until you choose another model.
        </Note>
      )}

      {(profiles.length > 0 || isSearch) && (
        <ul className="space-y-1.5">
          {profiles.map(profile => (
            <li key={profile.name} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
              <span className="font-mono text-foreground">{profile.model}</span>
              <ProfileFacts settings={settings} name={profile.name} />
            </li>
          ))}
          {isSearch && (
            <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
              <span className="font-mono text-foreground">{settings.embedding.model}</span>
              <Tooltip content="Used for semantic Belief search">
                <span className="inline-flex items-center gap-1 rounded-[5px] bg-inset px-1.5 py-0.5 text-[11px] text-secondary-text">
                  <SearchIcon aria-hidden="true" className="size-3 flex-none" />
                  <span>Search</span>
                </span>
              </Tooltip>
            </li>
          )}
        </ul>
      )}

      <ConfirmDialog
        open={asking !== null}
        onOpenChange={open => !open && setAsking(null)}
        title={asking === "remove" ? `Remove ${label}?` : `Clear API key for ${label}?`}
        description={
          asking === "remove"
            ? "Removes this provider's API key, prices, and models from BeliefLoop. Past usage history is kept."
            : isInUse
              ? "Tasks using this provider will pause until a new API key is saved. Server environment keys will not be used as a fallback."
              : "No tasks currently use this provider."
        }
        confirmLabel={asking === "remove" ? "Remove" : "Clear key"}
        destructive
        pending={credential.isPending || update.isPending}
        onConfirm={confirm}
      />
    </div>
  )
}

function usePrice() {
  const { data } = useApiQuery("getModelPrices")
  return (provider: string | null, model: string | null) => {
    const named = `${provider}/${model}`
    return data?.prices.find(price => price.model === named) ?? data?.reported.find(price => price.model === named) ?? null
  }
}

function ProfileFacts({ settings, name }: { settings: ModelSettings; name: string }) {
  const priceOf = usePrice()
  const profile = settings.profiles.find(each => each.name === name)
  return profile ? <ModelFacts model={{ ...profile.limits, price: priceOf(profile.provider, profile.model), hasOtherPrices: false }} /> : null
}

// What Radix needs in place of an empty value.
const INHERITED = "-"

function Roles({ settings }: { settings: ModelSettings }) {
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const update = useApiMutation("updateModelSettings")
  const labelOf = (name: string) => {
    const profile = settings.profiles.find(each => each.name === name)
    if (!profile) return name
    const isTwice = settings.profiles.filter(({ provider, model }) => provider === profile.provider && model === profile.model).length > 1
    const provider = settings.providers.find(each => each.name === profile.provider)?.label ?? profile.provider
    return `${profile.model} · ${provider}${isTwice ? ` (${name})` : ""}`
  }
  const change = (body: object) => update.mutate({ body: { expectedVersion: settings.version, ...body } }, { onError: error => showErrorToast(error) })
  const items = settings.profiles.map(({ name }) => (
    <SelectItem key={name} value={name}>
      {labelOf(name)}
    </SelectItem>
  ))
  const isLocked = !settings.canChange || update.isPending
  const setRole = (role: ModelRole, value: string) => change({ roles: { [role]: value === INHERITED ? null : value } })

  return (
    <SettingsGroup title="Models in use">
      <div className="divide-y divide-hairline-subtle">
        <Row label="Default" htmlFor="model-default" task="Used by tasks without a dedicated model">
          <Select value={settings.generation.profile} disabled={isLocked} onValueChange={value => change({ generation: value })}>
            <SelectTrigger id="model-default" variant="outline" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>{items}</SelectContent>
          </Select>
        </Row>
        {settings.roles.map(({ role, profile, source, problem, notices }) => (
          <Row key={role} label={ROLE_LABELS[role].label} htmlFor={`model-${role}`} task={ROLE_LABELS[role].task}>
            <Select value={source === "assigned" ? profile : INHERITED} disabled={isLocked} onValueChange={value => setRole(role, value)}>
              <SelectTrigger id={`model-${role}`} variant="outline" size="sm" data-source={source}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={INHERITED}>
                  {source === "assigned" ? "Use default" : `${source === "built_in" ? "Built-in" : "Default"}: ${labelOf(profile)}`}
                </SelectItem>
                {items}
              </SelectContent>
            </Select>
            {problem && <Hint isProblem>{PROBLEM_LABELS[problem]}</Hint>}
            {!problem && notices.map(notice => <Hint key={notice}>{NOTICE_LABELS[notice]}</Hint>)}
          </Row>
        ))}
        {settings.unusableProfiles.length > 0 && (
          <div className="space-y-2 px-4 py-3">
            {settings.unusableProfiles.map(({ name, problem }) => (
              <Hint key={name} isProblem>
                {name}: {problem}
              </Hint>
            ))}
          </div>
        )}
      </div>
    </SettingsGroup>
  )
}

// The model that finds Beliefs by their meaning. It needs no model of a task, and another one needs a new index.
function Search({ settings }: { settings: ModelSettings }) {
  const [isChoosing, setChoosing] = useState(false)
  const { provider, model, source, problem, isIndexed } = settings.embedding
  const label = settings.providers.find(({ name }) => name === provider)?.label ?? provider
  return (
    <SettingsGroup
      title="Search"
      description="Semantic search model for Beliefs."
      action={
        settings.canChange && (
          <Button variant="outline" size="sm" onClick={() => setChoosing(true)}>
            Change…
          </Button>
        )
      }
    >
      <div data-search="" className="space-y-1.5 px-4 py-3">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono text-xs text-foreground">{model}</span>
          <span className="text-xs text-muted-foreground">
            {label}
            {source === "built_in" && " · built-in"}
          </span>
          {isIndexed && <Badge variant="success">Index ready</Badge>}
        </p>
        {problem ? (
          <Hint isProblem>{PROBLEM_LABELS[problem]} The previous index remains active, or search may fall back to keyword matching.</Hint>
        ) : (
          isIndexed === false && <Hint>Building search index for this model. Search will continue using the previous index until ready.</Hint>
        )}
      </div>
      {isChoosing && <ChooseSearchModelDialog settings={settings} onClose={() => setChoosing(false)} />}
    </SettingsGroup>
  )
}

function Row({ label, htmlFor, task, children }: { label: string; htmlFor: string; task: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start gap-2 px-4 py-3 sm:grid-cols-[240px_minmax(0,1fr)]">
      <div className="space-y-0.5">
        <label htmlFor={htmlFor} className="text-sm font-medium text-foreground">
          {label}
        </label>
        <p className="text-xs text-muted-foreground">{task}</p>
      </div>
      <div className="min-w-0 space-y-1.5">{children}</div>
    </div>
  )
}

function Hint({ isProblem = false, children }: { isProblem?: boolean; children: ReactNode }) {
  return (
    <p className={isProblem ? "flex items-start gap-1.5 text-xs text-destructive" : "flex items-start gap-1.5 text-xs text-muted-foreground"}>
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-3 flex-none" />
      <span>{children}</span>
    </p>
  )
}
