import { type ModelProviderCheck, type ModelProviderView, type ModelRole, type ModelSettings, WAITING_FOR_START } from "@beliefloop/contracts/http"
import { AlertTriangle, Loader2, Plus } from "lucide-react"
import { type ReactNode, useState } from "react"
import { uniqueBy, useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
    <div className="flex flex-col gap-7">
      {!settings.canChange && (
        <Note tone="unsure" title="Read-only">
          The operator has not set <code className="font-mono">SETTINGS_ENCRYPTION_KEY</code>, so no key can be stored and nothing can be changed here.
        </Note>
      )}
      <PaidWork settings={settings} />

      <Section
        title="Providers"
        description="Where models run. Each has its own key."
        action={
          settings.canChange && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden="true" className="size-3.5" />
              Add provider
            </Button>
          )
        }
      >
        {settings.providers.map(provider => (
          <ProviderRow key={provider.name} settings={settings} provider={provider} onChooseModel={() => setChoosingAt(provider.name)} />
        ))}
      </Section>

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

function Section({ title, description, action, children }: { title: string; description: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold tracking-[-0.01em] text-foreground">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      <div className="divide-y divide-hairline-subtle overflow-hidden rounded-[10px] border border-hairline bg-card">{children}</div>
    </section>
  )
}

// A model that is ready is no permission to pay. This asks for it in its own step.
function PaidWork({ settings }: { settings: ModelSettings }) {
  const { data } = useApiQuery("getRuntime")
  const resume = useApiMutation("resumePaidCalls")
  const pause = useApiMutation("pausePaidCalls")
  const showToast = useUiStore(state => state.showToast)
  const [isAsking, setAsking] = useState(false)
  if (!data) return null
  if (!data.paidCalls.isPaused) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>Models may be called. The providers charge for it.</span>
        <Button
          variant="link"
          size="sm"
          className="text-xs"
          disabled={pause.isPending}
          onClick={() => pause.mutate({ body: {} }, { onSuccess: () => showToast("Paid calls are paused") })}
        >
          Pause paid calls
        </Button>
        <ApiErrorBanner error={pause.error} />
      </div>
    )
  }
  const isWaiting = isWaitingForStart(data.paidCalls, WAITING_FOR_START)
  const hasTasks = hasTaskModel(settings)
  const isReady = hasTasks || isPaidSearch(settings)
  return (
    <>
      <Note tone="unsure" title={isWaiting ? "Paid work has not started yet" : "Paid calls are paused"}>
        <p>
          {isWaiting
            ? !isReady
              ? "No model is ready yet. Choose one, and start then."
              : "A model is ready and nothing was sent to it. Everything that was added so far waits until you start."
            : `${data.paidCalls.reason ?? "Somebody paused them."} A change of the models does not end the pause.`}
        </p>
        <Button size="sm" className="mt-2" disabled={!isReady || resume.isPending} onClick={() => setAsking(true)}>
          {isWaiting ? "Start paid work…" : "Resume…"}
        </Button>
      </Note>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setAsking}
        title={isWaiting ? "Start paid work?" : "Resume paid calls?"}
        description={`${
          hasTasks
            ? "The server then sends waiting documents, pull requests, conclusions and questions to the models below, and goes on by itself."
            : "The server then sends the text of every Belief to the model for the search, and later every new Belief and every search."
        } The providers charge for that. You can pause it here at any time.`}
        confirmLabel={resume.isPending ? "Starting…" : "Start"}
        pending={resume.isPending}
        onConfirm={() =>
          resume.mutate(
            { body: {} },
            {
              onSuccess: () => {
                setAsking(false)
                showToast("Paid work runs")
              },
            },
          )
        }
      >
        <ApiErrorBanner error={resume.error} />
      </ConfirmDialog>
    </>
  )
}

function ProviderRow({ settings, provider, onChooseModel }: { settings: ModelSettings; provider: ModelProviderView; onChooseModel: () => void }) {
  const showToast = useUiStore(state => state.showToast)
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
          showToast(`Stored the key of ${label}`)
        },
      },
    )
  const confirm = () => {
    const done = {
      onSuccess: () => {
        setAsking(null)
        setCheck(null)
        showToast(asking === "remove" ? `Removed ${label}` : `Cleared the key of ${label}`)
      },
    }
    if (asking === "remove") update.mutate({ body: { expectedVersion: settings.version, ...removalOf(settings, name) } }, done)
    else credential.mutate({ params: { provider: name }, body: { expectedVersion: settings.version, credential: { action: "clear" } } }, done)
  }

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
          <p className="truncate font-mono text-[11px] text-muted-foreground">{provider.baseUrl ?? "Runs here and costs nothing"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!isServer && (
            <Button
              variant="outline"
              size="sm"
              disabled={test.isPending || !isReady}
              onClick={() => test.mutate({ params: { provider: name }, body: {} }, { onSuccess: setCheck })}
            >
              {test.isPending && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
              Test connection
            </Button>
          )}
          {settings.canChange && !isServer && (
            <>
              <Button variant="outline" size="sm" onClick={() => setEditing(!isEditing)} aria-expanded={isEditing}>
                {stored.isSet ? "Replace key" : "Set key"}
              </Button>
              {provider.modelTypes.includes("generation") && (
                <Button variant="outline" size="sm" disabled={!isReady} onClick={onChooseModel}>
                  Choose model
                </Button>
              )}
              {provider.origin === "added" && !isInUse ? (
                <Button variant="ghost" size="sm" onClick={() => setAsking("remove")}>
                  Remove
                </Button>
              ) : (
                stored.isSet && (
                  <Button variant="ghost" size="sm" onClick={() => setAsking("clear")}>
                    Clear key
                  </Button>
                )
              )}
            </>
          )}
        </div>
      </div>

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
            aria-label={`API key of ${label}`}
            placeholder="Paste the API key"
            value={key}
            onChange={event => setKey(event.target.value)}
            disabled={credential.isPending}
            className="min-w-[220px] flex-1 py-2"
          />
          <Button type="submit" size="sm" disabled={!key.trim() || credential.isPending}>
            {credential.isPending ? "Saving…" : "Save key"}
          </Button>
        </form>
      )}

      <ApiErrorBanner error={test.error ?? credential.error ?? update.error} />
      {check && <OutcomeNote outcome={check.outcome} isKeyValid={check.isKeyValid} />}
      {gone.length > 0 && (
        <Note tone="unsure" title={`No longer offered: ${gone.map(({ model }) => model).join(", ")}`}>
          The provider ended it, or your account may not use it. It stays configured, and nothing takes its place by itself. Choose another model.
        </Note>
      )}

      {(profiles.length > 0 || isSearch) && (
        <ul className="space-y-1.5">
          {profiles.map(profile => (
            <li key={profile.name} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="font-mono text-foreground">{profile.model}</span>
              <ProfileFacts settings={settings} name={profile.name} />
            </li>
          ))}
          {isSearch && (
            <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="font-mono text-foreground">{settings.embedding.model}</span>
              <Badge variant="outline">For the search</Badge>
            </li>
          )}
        </ul>
      )}

      <ConfirmDialog
        open={asking !== null}
        onOpenChange={open => !open && setAsking(null)}
        title={asking === "remove" ? `Remove ${label}?` : `Clear the key of ${label}?`}
        description={
          asking === "remove"
            ? "Its key, its prices and its models are removed from BeliefLoop. What was recorded about earlier calls stays."
            : isInUse
              ? "What uses it stops until a key is stored again. A key in the environment does not take its place."
              : "Nothing uses this provider at the moment."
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
  const showToast = useUiStore(state => state.showToast)
  const update = useApiMutation("updateModelSettings")
  const labelOf = (name: string) => {
    const profile = settings.profiles.find(each => each.name === name)
    if (!profile) return name
    const isTwice = settings.profiles.filter(({ provider, model }) => provider === profile.provider && model === profile.model).length > 1
    const provider = settings.providers.find(each => each.name === profile.provider)?.label ?? profile.provider
    return `${profile.model} · ${provider}${isTwice ? ` (${name})` : ""}`
  }
  const change = (body: object, message: string) =>
    update.mutate({ body: { expectedVersion: settings.version, ...body } }, { onSuccess: () => showToast(message) })
  const items = settings.profiles.map(({ name }) => (
    <SelectItem key={name} value={name}>
      {labelOf(name)}
    </SelectItem>
  ))
  const isLocked = !settings.canChange || update.isPending
  const setRole = (role: ModelRole, value: string) => change({ roles: { [role]: value === INHERITED ? null : value } }, `${ROLE_LABELS[role].label} changed`)

  return (
    <Section title="Models in use" description="One default is enough. Give a task a model of its own only if it needs one.">
      <Row label="Default" htmlFor="model-default" task="For every task without a model of its own">
        <Select value={settings.generation.profile} disabled={isLocked} onValueChange={value => change({ generation: value }, "Default changed")}>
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
                {source === "assigned" ? "No model of its own" : `${source === "built_in" ? "Built in" : "Default"}: ${labelOf(profile)}`}
              </SelectItem>
              {items}
            </SelectContent>
          </Select>
          {problem && <Hint isProblem>{PROBLEM_LABELS[problem]}</Hint>}
          {!problem && notices.map(notice => <Hint key={notice}>{NOTICE_LABELS[notice]}</Hint>)}
        </Row>
      ))}
      {(update.error || settings.unusableProfiles.length > 0) && (
        <div className="space-y-2 px-4 py-3">
          <ApiErrorBanner error={update.error} />
          {settings.unusableProfiles.map(({ name, problem }) => (
            <Hint key={name} isProblem>
              {name}: {problem}
            </Hint>
          ))}
        </div>
      )}
    </Section>
  )
}

// The model that finds Beliefs by their meaning. It needs no model of a task, and another one needs a new index.
function Search({ settings }: { settings: ModelSettings }) {
  const [isChoosing, setChoosing] = useState(false)
  const { provider, model, source, problem, isIndexed } = settings.embedding
  const label = settings.providers.find(({ name }) => name === provider)?.label ?? provider
  return (
    <Section
      title="Search"
      description="The model that finds Beliefs by their meaning."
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
            {source === "built_in" && " · built in"}
          </span>
          {isIndexed && <Badge variant="success">Index is ready</Badge>}
        </p>
        {problem ? (
          <Hint isProblem>{PROBLEM_LABELS[problem]}. The earlier index stays, and a search may compare words only</Hint>
        ) : (
          isIndexed === false && <Hint>The index for this model is not ready yet. The search uses the earlier one until then</Hint>
        )}
      </div>
      {isChoosing && <ChooseSearchModelDialog settings={settings} onClose={() => setChoosing(false)} />}
    </Section>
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
