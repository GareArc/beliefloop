import { ApiErrorCode, type ModelPrice, ModelProfileOrigin, type ModelSettings, ModelType } from "@beliefloop/contracts/http"
import { ChevronRight, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react"
import { useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  formatBytesShort,
  isValidMaxRequestBytes,
  MAX_REQUEST_BYTES,
  MIN_REQUEST_BYTES,
  requiresKeepKeyConfirmation,
  ROLE_DISPLAY_NAMES,
} from "@/features/settings/settings-helpers"
import { SettingsGroup } from "@/features/settings/settings-shared"
import { useUiStore } from "@/store/ui"

const MIN_REQUEST_KB = Math.round(MIN_REQUEST_BYTES / 1024)
const MAX_REQUEST_KB = Math.round(MAX_REQUEST_BYTES / 1024)

function kbToBytes(kbText: string): number {
  const parsed = Number(kbText)
  if (!Number.isFinite(parsed)) return Number.NaN
  return Math.round(parsed * 1024)
}

function originLabel(origin: ModelProfileOrigin): string {
  if (origin === ModelProfileOrigin.Added) return "Custom"
  if (origin === ModelProfileOrigin.Changed) return "Customized"
  return "Built-in"
}

export function ModelsAdvancedSection({
  settings,
  readOnly,
  onConflict,
}: {
  settings: ModelSettings
  readOnly: boolean
  onConflict: (snapshot: ModelSettings) => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const updateSettings = useApiMutation("updateModelSettings")

  const generationProviders = settings.providers.filter(provider => provider.modelTypes.includes(ModelType.Generation))
  const [addingProfile, setAddingProfile] = useState(false)
  const [newProfileName, setNewProfileName] = useState("")
  const [newProfileProvider, setNewProfileProvider] = useState(generationProviders[0]?.name ?? "")
  const [newProfileModel, setNewProfileModel] = useState("")
  const [newProfileKb, setNewProfileKb] = useState("1024")

  const [editingProfile, setEditingProfile] = useState<string | null>(null)
  const [editModel, setEditModel] = useState("")
  const [editKb, setEditKb] = useState("")

  const [baseUrlDrafts, setBaseUrlDrafts] = useState<Record<string, string>>({})
  const [keepKeyConfirmed, setKeepKeyConfirmed] = useState<Record<string, boolean>>({})

  const [draftConcurrent, setDraftConcurrent] = useState<number | null>(null)
  const concurrentCalls = draftConcurrent ?? settings.concurrentCalls.value

  const runModelPatch = (body: Parameters<typeof updateSettings.mutate>[0]["body"], toastMessage: string, onDone?: () => void) => {
    const snapshot = settings
    updateSettings.mutate(
      { body },
      {
        onSuccess: () => {
          onDone?.()
          showToast(toastMessage)
        },
        onError: error => {
          if (hasCode(error, ApiErrorCode.Conflict)) {
            onConflict(snapshot)
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const handleAddProfile = () => {
    const name = newProfileName.trim()
    const model = newProfileModel.trim()
    const bytes = kbToBytes(newProfileKb)
    if (!name || !newProfileProvider || !model || !isValidMaxRequestBytes(bytes)) return
    runModelPatch(
      {
        expectedVersion: settings.version,
        profiles: {
          [name]: { provider: newProfileProvider, model, maxRequestBytes: bytes },
        },
      },
      `Added profile ${name}`,
      () => {
        setAddingProfile(false)
        setNewProfileName("")
        setNewProfileModel("")
        setNewProfileKb("1024")
      },
    )
  }

  const handleSaveEditProfile = (profileName: string) => {
    const model = editModel.trim()
    const bytes = kbToBytes(editKb)
    if (!model || !isValidMaxRequestBytes(bytes)) return
    runModelPatch(
      {
        expectedVersion: settings.version,
        profiles: {
          [profileName]: { model, maxRequestBytes: bytes },
        },
      },
      `Updated profile ${profileName}`,
      () => setEditingProfile(null),
    )
  }

  const handleDeleteOrRestoreProfile = (profileName: string, origin: ModelProfileOrigin) => {
    runModelPatch(
      {
        expectedVersion: settings.version,
        profiles: { [profileName]: null },
      },
      origin === ModelProfileOrigin.Added ? `Removed profile ${profileName}` : `Restored built-in profile ${profileName}`,
      () => {
        if (editingProfile === profileName) setEditingProfile(null)
      },
    )
  }

  const handleSaveProviderAddress = (providerName: string, nextUrl: string, keepKey: boolean) => {
    runModelPatch(
      {
        expectedVersion: settings.version,
        providers: {
          [providerName]: { baseUrl: nextUrl, ...(keepKey ? { keepKey: true } : {}) },
        },
      },
      `Updated address for ${providerName}`,
      () => {
        setBaseUrlDrafts(prev => {
          const copy = { ...prev }
          delete copy[providerName]
          return copy
        })
        setKeepKeyConfirmed(prev => {
          const copy = { ...prev }
          delete copy[providerName]
          return copy
        })
      },
    )
  }

  const handleSaveConcurrency = () => {
    const clamped = Math.max(1, Math.min(64, Math.round(concurrentCalls)))
    runModelPatch(
      {
        expectedVersion: settings.version,
        concurrentCalls: clamped,
      },
      `Updated concurrent calls to ${clamped}`,
      () => setDraftConcurrent(null),
    )
  }

  return (
    <Collapsible className="border-t border-hairline-subtle pt-5">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-foreground transition-colors hover:text-purple focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
        >
          <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground transition-transform duration-150" />
          <span>Advanced</span>
        </button>
      </CollapsibleTrigger>

      <CollapsibleContent className="flex flex-col gap-6 pt-5">
        {/* Profiles */}
        <SettingsGroup
          title="Profiles"
          action={
            !readOnly &&
            !addingProfile && (
              <Button type="button" variant="outline" size="sm" onClick={() => setAddingProfile(true)}>
                <Plus aria-hidden="true" className="size-3.5" />
                <span>Add profile</span>
              </Button>
            )
          }
        >
          {addingProfile && !readOnly && (
            <div className="flex flex-col gap-3 border-b border-hairline-subtle bg-inset/50 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Profile name" htmlFor="new-profile-name">
                  <Input
                    id="new-profile-name"
                    placeholder="e.g. fast-custom"
                    value={newProfileName}
                    onChange={event => setNewProfileName(event.target.value)}
                  />
                </Field>
                <Field label="Provider" htmlFor="new-profile-provider">
                  <Select value={newProfileProvider} onValueChange={setNewProfileProvider}>
                    <SelectTrigger id="new-profile-provider" variant="outline" size="sm">
                      <SelectValue placeholder="Choose provider" />
                    </SelectTrigger>
                    <SelectContent>
                      {generationProviders.map(provider => (
                        <SelectItem key={provider.name} value={provider.name}>
                          {provider.label} ({provider.name})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Model ID" htmlFor="new-profile-model">
                  <Input
                    id="new-profile-model"
                    placeholder="As named by provider"
                    value={newProfileModel}
                    onChange={event => setNewProfileModel(event.target.value)}
                  />
                </Field>
                <Field label="Max request size (KB)" htmlFor="new-profile-kb" hint="Reading sources needs at least 1024 KB (1 MB).">
                  <Input
                    id="new-profile-kb"
                    type="number"
                    min={MIN_REQUEST_KB}
                    max={MAX_REQUEST_KB}
                    value={newProfileKb}
                    onChange={event => setNewProfileKb(event.target.value)}
                    className="tabular-nums"
                  />
                </Field>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setAddingProfile(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    !newProfileName.trim() ||
                    !newProfileProvider ||
                    !newProfileModel.trim() ||
                    !isValidMaxRequestBytes(kbToBytes(newProfileKb)) ||
                    updateSettings.isPending
                  }
                  onClick={handleAddProfile}
                >
                  {updateSettings.isPending ? "Adding…" : "Add profile"}
                </Button>
              </div>
            </div>
          )}

          <div className="divide-y divide-hairline-subtle">
            {settings.profiles.map(profile => {
              const isEditing = editingProfile === profile.name
              return (
                <div key={profile.name} className="flex flex-col gap-2 px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <strong className="font-mono text-foreground">{profile.name}</strong>
                      <span className="font-mono text-secondary-text">
                        {profile.provider}/{profile.model}
                      </span>
                      <span className="text-muted-foreground">
                        {formatBytesShort(profile.maxRequestBytes)}
                        {profile.origin !== ModelProfileOrigin.BuiltIn ? ` · ${originLabel(profile.origin)}` : ""}
                        {profile.usedBy.length > 0 ? ` · ${profile.usedBy.map(role => ROLE_DISPLAY_NAMES[role] ?? role).join(", ")}` : ""}
                      </span>
                    </div>

                    {!readOnly && (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (isEditing) {
                              setEditingProfile(null)
                            } else {
                              setEditingProfile(profile.name)
                              setEditModel(profile.model)
                              setEditKb(String(Math.max(MIN_REQUEST_KB, Math.round(profile.maxRequestBytes / 1024))))
                            }
                          }}
                        >
                          {isEditing ? "Close" : "Edit"}
                        </Button>
                        {profile.origin !== ModelProfileOrigin.BuiltIn && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={updateSettings.isPending || (profile.origin === ModelProfileOrigin.Added && profile.usedBy.length > 0)}
                            onClick={() => handleDeleteOrRestoreProfile(profile.name, profile.origin)}
                          >
                            {profile.origin === ModelProfileOrigin.Added ? (
                              <>
                                <Trash2 aria-hidden="true" className="size-3.5 text-destructive" />
                                <span className="text-destructive">Remove</span>
                              </>
                            ) : (
                              <>
                                <RotateCcw aria-hidden="true" className="size-3.5" />
                                <span>Restore</span>
                              </>
                            )}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  {isEditing && !readOnly && (
                    <div className="flex flex-wrap items-end gap-2 pt-1">
                      <div className="min-w-[180px] flex-1">
                        <Field label="Model ID" htmlFor={`edit-model-${profile.name}`}>
                          <Input id={`edit-model-${profile.name}`} value={editModel} onChange={event => setEditModel(event.target.value)} />
                        </Field>
                      </div>
                      <div className="w-40">
                        <Field label="Max request size (KB)" htmlFor={`edit-kb-${profile.name}`}>
                          <Input
                            id={`edit-kb-${profile.name}`}
                            type="number"
                            min={MIN_REQUEST_KB}
                            max={MAX_REQUEST_KB}
                            value={editKb}
                            onChange={event => setEditKb(event.target.value)}
                            className="tabular-nums"
                          />
                        </Field>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!editModel.trim() || !isValidMaxRequestBytes(kbToBytes(editKb)) || updateSettings.isPending}
                        onClick={() => handleSaveEditProfile(profile.name)}
                      >
                        Save
                      </Button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </SettingsGroup>

        {/* Provider addresses */}
        <SettingsGroup title="Provider addresses">
          <div className="divide-y divide-hairline-subtle">
            {settings.providers.map(provider => {
              if (provider.baseUrl === null) {
                return (
                  <div key={provider.name} className="grid grid-cols-1 items-center gap-x-4 gap-y-1 px-4 py-3 text-xs sm:grid-cols-[200px_minmax(0,1fr)]">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                      <strong className="font-mono text-sm break-all text-foreground">{provider.name}</strong>
                      <span className="text-[11px] text-muted-foreground">(local)</span>
                    </div>
                    <span className="text-muted-foreground">Runs on this server (free)</span>
                  </div>
                )
              }

              const selectedUrl = baseUrlDrafts[provider.name] ?? provider.baseUrl
              const changed = selectedUrl !== provider.baseUrl
              const needsKeepKey = requiresKeepKeyConfirmation(provider, selectedUrl)
              const confirmed = Boolean(keepKeyConfirmed[provider.name])
              const kindBaseUrls = settings.providerKinds.find(kind => kind.adapter === provider.adapter)?.baseUrls ?? []
              const options = Array.from(
                new Set([provider.baseUrl, ...(provider.builtInBaseUrl ? [provider.builtInBaseUrl] : []), ...kindBaseUrls, ...settings.approvedBaseUrls]),
              )

              return (
                <div key={provider.name} className="flex flex-col gap-2 px-4 py-3 text-xs">
                  <div className="grid grid-cols-1 items-center gap-x-4 gap-y-2 sm:grid-cols-[200px_minmax(0,1fr)]">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                      <strong className="font-mono text-sm break-all text-foreground">{provider.name}</strong>
                      {!provider.canChangeBaseUrl && <span className="text-[11px] text-muted-foreground">(fixed)</span>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        value={selectedUrl}
                        disabled={readOnly || !provider.canChangeBaseUrl || updateSettings.isPending}
                        onValueChange={value => {
                          setBaseUrlDrafts(prev => ({ ...prev, [provider.name]: value }))
                          setKeepKeyConfirmed(prev => ({ ...prev, [provider.name]: false }))
                        }}
                      >
                        <SelectTrigger variant="outline" size="sm" className="min-w-[200px] flex-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {options.map(url => (
                            <SelectItem key={url} value={url}>
                              {url}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      {changed && !readOnly && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={(needsKeepKey && !confirmed) || updateSettings.isPending}
                          onClick={() => handleSaveProviderAddress(provider.name, selectedUrl, confirmed)}
                        >
                          Apply
                        </Button>
                      )}
                    </div>
                  </div>

                  {changed && needsKeepKey && (
                    <label htmlFor={`keep-key-${provider.name}`} className="flex cursor-pointer items-start gap-2 text-foreground sm:pl-[216px]">
                      <Checkbox
                        id={`keep-key-${provider.name}`}
                        checked={confirmed}
                        onCheckedChange={checked => setKeepKeyConfirmed(prev => ({ ...prev, [provider.name]: checked === true }))}
                        className="mt-0.5"
                      />
                      <span>Confirm sending the stored API key for {provider.name} to this new address</span>
                    </label>
                  )}
                </div>
              )
            })}
          </div>
        </SettingsGroup>

        {/* Concurrency */}
        <SettingsGroup title="Concurrency">
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <label htmlFor="models-concurrent-calls" className="text-sm font-medium text-foreground">
              Concurrent model calls
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="models-concurrent-calls"
                type="number"
                min={1}
                max={64}
                value={concurrentCalls}
                disabled={readOnly || updateSettings.isPending}
                onChange={event => {
                  const parsed = Number(event.target.value)
                  if (Number.isFinite(parsed) && parsed >= 1) setDraftConcurrent(Math.min(64, Math.round(parsed)))
                }}
                className="w-24 text-right tabular-nums"
              />
              {!readOnly && draftConcurrent !== null && draftConcurrent !== settings.concurrentCalls.value && (
                <Button type="button" size="sm" disabled={updateSettings.isPending} onClick={handleSaveConcurrency}>
                  Save
                </Button>
              )}
            </div>
          </div>
        </SettingsGroup>

        {/* Model Prices */}
        <ModelPricesCard readOnly={readOnly} />
      </CollapsibleContent>
    </Collapsible>
  )
}

function ModelPricesCard({ readOnly }: { readOnly: boolean }) {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const pricesQuery = useApiQuery("getModelPrices")
  const updatePrices = useApiMutation("updateModelPrices")

  const [modelKey, setModelKey] = useState("")
  const [inputPrice, setInputPrice] = useState("")
  const [cachedPrice, setCachedPrice] = useState("")
  const [outputPrice, setOutputPrice] = useState("")

  const data = pricesQuery.data

  const handleSavePrice = () => {
    if (!data) return
    const key = modelKey.trim()
    const input = Number(inputPrice)
    const output = Number(outputPrice)
    const cached = cachedPrice.trim() === "" ? null : Number(cachedPrice)
    if (
      !key ||
      !Number.isFinite(input) ||
      input < 0 ||
      !Number.isFinite(output) ||
      output < 0 ||
      (cached !== null && (!Number.isFinite(cached) || cached < 0))
    ) {
      return
    }
    const entry: ModelPrice = {
      inputUsdPerMillion: input,
      cachedInputUsdPerMillion: cached,
      outputUsdPerMillion: output,
    }
    updatePrices.mutate(
      {
        body: {
          expectedVersion: data.version,
          prices: { [key]: entry },
        },
      },
      {
        onSuccess: () => {
          setModelKey("")
          setInputPrice("")
          setCachedPrice("")
          setOutputPrice("")
          showToast(`Saved price for ${key}`)
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleRemovePrice = (target: string) => {
    if (!data) return
    updatePrices.mutate(
      {
        body: {
          expectedVersion: data.version,
          prices: { [target]: null },
        },
      },
      {
        onSuccess: () => showToast(`Removed price for ${target}`),
        onError: error => showErrorToast(error),
      },
    )
  }

  return (
    <SettingsGroup title="Model prices">
      <div className="flex flex-col">
        {pricesQuery.error && (
          <div className="p-4 pb-0">
            <ApiErrorBanner error={pricesQuery.error} />
          </div>
        )}

        {pricesQuery.isLoading && !data && (
          <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            <span>Loading model prices…</span>
          </div>
        )}

        {data && (
          <>
            {data.unpriced.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-hairline-subtle bg-inset/50 px-4 py-2 text-xs">
                <span className="text-muted-foreground">Unpriced:</span>
                {data.unpriced.map(model => (
                  <Button
                    key={model}
                    type="button"
                    variant="link"
                    size="sm"
                    disabled={readOnly || !data.canChange}
                    onClick={() => setModelKey(model)}
                    className="font-mono text-[11px]"
                  >
                    + {model}
                  </Button>
                ))}
              </div>
            )}

            {data.prices.length > 0 && (
              <div className="divide-y divide-hairline-subtle border-b border-hairline-subtle text-xs">
                {data.prices.map(item => (
                  <div key={item.model} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                      <strong className="font-mono text-foreground">{item.model}</strong>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        in ${item.inputUsdPerMillion} · cached {item.cachedInputUsdPerMillion !== null ? `$${item.cachedInputUsdPerMillion}` : "—"} · out $
                        {item.outputUsdPerMillion}
                      </span>
                    </div>
                    {!readOnly && data.canChange && (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setModelKey(item.model)
                            setInputPrice(String(item.inputUsdPerMillion))
                            setCachedPrice(item.cachedInputUsdPerMillion !== null ? String(item.cachedInputUsdPerMillion) : "")
                            setOutputPrice(String(item.outputUsdPerMillion))
                          }}
                        >
                          Edit
                        </Button>
                        <Button type="button" variant="ghost" size="sm" disabled={updatePrices.isPending} onClick={() => handleRemovePrice(item.model)}>
                          <Trash2 aria-hidden="true" className="size-3.5 text-destructive" />
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {!readOnly && data.canChange && (
              <div className="grid grid-cols-1 gap-2.5 p-4 sm:grid-cols-4">
                <div className="sm:col-span-4">
                  <Field label="Model" htmlFor="price-model">
                    <Input
                      id="price-model"
                      placeholder="deepseek/deepseek-chat"
                      value={modelKey}
                      onChange={event => setModelKey(event.target.value)}
                      className="font-mono text-xs"
                    />
                  </Field>
                </div>
                <Field label="Input ($/1M)" htmlFor="price-input">
                  <Input
                    id="price-input"
                    type="number"
                    step="any"
                    min={0}
                    value={inputPrice}
                    onChange={event => setInputPrice(event.target.value)}
                    className="tabular-nums"
                  />
                </Field>
                <Field label="Cached ($/1M)" htmlFor="price-cached">
                  <Input
                    id="price-cached"
                    type="number"
                    step="any"
                    min={0}
                    placeholder="Optional"
                    value={cachedPrice}
                    onChange={event => setCachedPrice(event.target.value)}
                    className="tabular-nums"
                  />
                </Field>
                <Field label="Output ($/1M)" htmlFor="price-output">
                  <Input
                    id="price-output"
                    type="number"
                    step="any"
                    min={0}
                    value={outputPrice}
                    onChange={event => setOutputPrice(event.target.value)}
                    className="tabular-nums"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    type="button"
                    size="sm"
                    className="w-full"
                    disabled={!modelKey.trim() || inputPrice === "" || outputPrice === "" || updatePrices.isPending}
                    onClick={handleSavePrice}
                  >
                    {updatePrices.isPending ? "Saving…" : "Save price"}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </SettingsGroup>
  )
}
