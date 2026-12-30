import { ApiErrorCode, type BackgroundMode, type RuntimeSettings, type RuntimeSettingsValues } from "@beliefloop/contracts/http"
import { AlertTriangle, ChevronRight, Info, Loader2, PauseCircle, PlayCircle } from "lucide-react"
import { useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { RuntimeDiagnosticsPanel } from "@/features/settings/runtime-diagnostics-panel"
import {
  describeRuntimeServerChanges,
  effectiveLimitText,
  isRuntimeValuesDirty,
  validateRuntimeValues,
  withBeliefsPerHour,
} from "@/features/settings/settings-helpers"
import { ConflictNotice, SettingsCardFooter, SettingsGroup, SettingsResetGroup } from "@/features/settings/settings-shared"
import { useUiStore } from "@/store/ui"

type SyncUnit = "minutes" | "hours"

const BACKGROUND_MODE_NOTICE: Record<BackgroundMode, string | null> = {
  full: null,
  reduced: "Background processing is reduced by this server's deployment settings. Effective limits are shown where they cap your setting.",
  off: "Background processing is disabled by this server's deployment settings.",
  unknown: "This server does not run background work on its own.",
}

export function RuntimeSettingsSection() {
  const { nameOf } = useViewer()
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  const settingsQuery = useApiQuery("getRuntimeSettings")
  const runtimeQuery = useApiQuery("getRuntime")
  const updateRuntime = useApiMutation("updateRuntimeSettings")
  const resetRuntime = useApiMutation("resetRuntimeSettings")
  const pauseCalls = useApiMutation("pausePaidCalls")
  const resumeCalls = useApiMutation("resumePaidCalls")

  const [draft, setDraft] = useState<RuntimeSettingsValues | null>(null)
  const [draftSyncUnit, setDraftSyncUnit] = useState<SyncUnit | null>(null)
  const [pauseReason, setPauseReason] = useState("")
  const [resetOpen, setResetOpen] = useState(false)
  const [conflictChanges, setConflictChanges] = useState<string[]>([])

  const settings = settingsQuery.data
  const runtime = runtimeQuery.data

  if (settingsQuery.isLoading && !settings) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>Loading runtime settings…</span>
      </div>
    )
  }

  if (!settings) {
    return <ApiErrorBanner error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />
  }

  const values = draft ?? settings.values
  const dirty = isRuntimeValuesDirty(settings.values, values)
  const paidCalls = runtime?.paidCalls
  const backgroundNotice = BACKGROUND_MODE_NOTICE[settings.backgroundWork]

  const patchValues = (updater: (current: RuntimeSettingsValues) => RuntimeSettingsValues) => {
    setDraft(prev => updater(prev ?? settings.values))
  }

  const handleConflict = async (snapshot: RuntimeSettings) => {
    const refreshed = await settingsQuery.refetch()
    if (refreshed.data) {
      setConflictChanges(describeRuntimeServerChanges(snapshot, refreshed.data))
    } else {
      setConflictChanges(["Another Admin updated runtime settings. Reloaded latest version."])
    }
  }

  const handleSave = () => {
    const snapshot = settings
    setConflictChanges([])
    updateRuntime.mutate(
      {
        body: {
          expectedVersion: settings.version,
          values,
        },
      },
      {
        onSuccess: () => {
          setDraft(null)
          showToast("Runtime settings saved")
        },
        onError: error => {
          if (hasCode(error, ApiErrorCode.Conflict)) {
            void handleConflict(snapshot)
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const handleConfirmReset = () => {
    const snapshot = settings
    setConflictChanges([])
    resetRuntime.mutate(
      { body: { expectedVersion: settings.version } },
      {
        onSuccess: () => {
          setDraft(null)
          setResetOpen(false)
          showToast("Runtime settings reset to defaults")
        },
        onError: error => {
          setResetOpen(false)
          if (hasCode(error, ApiErrorCode.Conflict)) {
            void handleConflict(snapshot)
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const handlePause = () => {
    const reason = pauseReason.trim()
    pauseCalls.mutate(
      { body: reason ? { reason } : {} },
      {
        onSuccess: () => {
          setPauseReason("")
          showToast("All paid model calls paused")
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleResume = () => {
    resumeCalls.mutate(
      { body: {} },
      {
        onSuccess: () => showToast("Paid model calls resumed"),
        onError: error => showErrorToast(error),
      },
    )
  }

  // Compare saved configured values against effective deployment limits (never the unsaved draft).
  const invEnabledLimit = effectiveLimitText(settings.values.investigation.isEnabled, settings.effective.investigation.isEnabled)
  const challengeLimit = effectiveLimitText(settings.values.challenge.isEnabled, settings.effective.challenge.isEnabled)
  const perHourLimit = effectiveLimitText(settings.values.investigation.beliefsPerHour, settings.effective.investigation.beliefsPerHour, "per hour")
  const inferredLimit = effectiveLimitText(
    settings.values.investigation.inferredBeliefsPerHour,
    settings.effective.investigation.inferredBeliefsPerHour,
    "per hour",
  )
  const syncLimit = effectiveLimitText(settings.values.collection.everyMinutes, settings.effective.collection.everyMinutes, "minutes")
  const explorationLimit = effectiveLimitText(settings.values.exploration.isEnabled, settings.effective.exploration.isEnabled)
  const guidanceCheckLimit = effectiveLimitText(settings.values.maintenance.checksGuidance, settings.effective.maintenance.checksGuidance)
  const sampleCheckLimit = effectiveLimitText(settings.values.maintenance.takesSamples, settings.effective.maintenance.takesSamples)
  const validationError = validateRuntimeValues(values)

  const syncUnit: SyncUnit = draftSyncUnit ?? (values.collection.everyMinutes % 60 === 0 ? "hours" : "minutes")
  const syncDisplayValue = syncUnit === "hours" ? Math.max(1, Math.round(values.collection.everyMinutes / 60)) : values.collection.everyMinutes

  return (
    <div className="flex flex-col gap-6">
      <ConflictNotice changes={conflictChanges} onDismiss={() => setConflictChanges([])} />

      <ApiErrorBanner error={runtimeQuery.error} />

      {backgroundNotice && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--warning)_28%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_45%,var(--background))] px-3.5 py-2.5 text-xs text-secondary-text"
        >
          <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-warning" />
          <span>{backgroundNotice}</span>
        </div>
      )}

      {/* Group 0: Live runtime diagnostics (components, index, allowance, failed tasks, schedule) */}
      <RuntimeDiagnosticsPanel runtime={runtime} isRefreshing={runtimeQuery.isFetching} onRefresh={() => void runtimeQuery.refetch()} />

      {/* Group 1: Paid model calls */}
      <SettingsGroup title="Paid model calls">
        <div className="flex flex-col gap-3 p-4">
          {paidCalls?.isPaused ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-start gap-2 text-xs leading-relaxed text-secondary-text">
                <span aria-hidden="true" className="mt-1.5 size-1.5 flex-none rounded-full bg-warning" />
                <p>
                  <strong className="font-medium text-warning">Paused</strong>
                  {paidCalls.changedBy ? ` by ${nameOf(paidCalls.changedBy)}` : ""}
                  {paidCalls.changedAt ? (
                    <>
                      {" "}
                      <RelativeTime value={paidCalls.changedAt} />
                    </>
                  ) : null}
                  {paidCalls.reason ? ` · ${paidCalls.reason}` : ""}. Members can continue reading, commenting, and resolving meanwhile.
                </p>
              </div>
              <Button type="button" size="sm" disabled={resumeCalls.isPending} onClick={handleResume}>
                <PlayCircle aria-hidden="true" className="size-3.5" />
                <span>{resumeCalls.isPending ? "Resuming…" : "Resume paid calls"}</span>
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {paidCalls && (
                <span className="inline-flex items-center gap-1.5 pr-1 text-xs text-secondary-text">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-green" />
                  <span>Active</span>
                </span>
              )}
              <Input
                type="text"
                maxLength={500}
                placeholder="Optional pause reason shown to other Admins"
                value={pauseReason}
                onChange={event => setPauseReason(event.target.value)}
                disabled={pauseCalls.isPending}
                className="min-w-[200px] flex-1"
              />
              <Button type="button" variant="outline" size="sm" disabled={pauseCalls.isPending} onClick={handlePause}>
                <PauseCircle aria-hidden="true" className="size-3.5" />
                <span>{pauseCalls.isPending ? "Pausing…" : "Pause all paid calls"}</span>
              </Button>
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* Group 2: Basic automation & cadence */}
      <SettingsGroup title="Automation">
        <div className="divide-y divide-hairline-subtle">
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="space-y-0.5">
              <label htmlFor="runtime-investigation-enabled" className="text-sm font-medium text-foreground">
                Automatic investigation
              </label>
              {invEnabledLimit && <DeploymentLimitTag text={invEnabledLimit} />}
            </div>
            <Switch
              id="runtime-investigation-enabled"
              label="Automatic investigation"
              checked={values.investigation.isEnabled}
              disabled={updateRuntime.isPending}
              onCheckedChange={checked =>
                patchValues(curr => ({
                  ...curr,
                  investigation: { ...curr.investigation, isEnabled: checked },
                }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="space-y-0.5">
              <label htmlFor="runtime-challenge-enabled" className="text-sm font-medium text-foreground">
                Second investigation by the Skeptic
              </label>
              <p className="text-xs text-muted-foreground">Turning this off reduces model usage by roughly half.</p>
              {challengeLimit && <DeploymentLimitTag text={challengeLimit} />}
            </div>
            <Switch
              id="runtime-challenge-enabled"
              label="Second investigation by the Skeptic"
              checked={values.challenge.isEnabled}
              disabled={updateRuntime.isPending}
              onCheckedChange={checked =>
                patchValues(curr => ({
                  ...curr,
                  challenge: { ...curr.challenge, isEnabled: checked },
                }))
              }
            />
          </div>

          <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <label htmlFor="runtime-beliefs-per-hour" className="text-sm font-medium text-foreground">
                Beliefs per hour
              </label>
              {perHourLimit && <DeploymentLimitTag text={perHourLimit} />}
            </div>
            <div className="flex items-center gap-2">
              <Input
                id="runtime-beliefs-per-hour"
                type="number"
                min={1}
                max={1000}
                value={values.investigation.beliefsPerHour}
                disabled={updateRuntime.isPending}
                onChange={event => {
                  const parsed = Number(event.target.value)
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    patchValues(curr => withBeliefsPerHour(curr, parsed))
                  }
                }}
                className="w-24 text-right tabular-nums"
              />
              <span className="text-xs text-muted-foreground">/ hour</span>
            </div>
          </div>

          <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <label htmlFor="runtime-collection-minutes" className="text-sm font-medium text-foreground">
                GitHub sync interval
              </label>
              {syncLimit && <DeploymentLimitTag text={syncLimit} />}
            </div>
            <div className="flex items-center gap-2">
              <Input
                id="runtime-collection-minutes"
                type="number"
                min={1}
                max={syncUnit === "hours" ? 24 : 1440}
                value={syncDisplayValue}
                disabled={updateRuntime.isPending}
                onChange={event => {
                  const parsed = Number(event.target.value)
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    const minutes = syncUnit === "hours" ? Math.min(24, Math.round(parsed)) * 60 : Math.min(1440, Math.round(parsed))
                    patchValues(curr => ({
                      ...curr,
                      collection: { everyMinutes: minutes },
                    }))
                  }
                }}
                className="w-20 text-right tabular-nums"
              />
              <Select
                value={syncUnit}
                disabled={updateRuntime.isPending}
                onValueChange={next => {
                  const nextUnit = next as SyncUnit
                  setDraftSyncUnit(nextUnit)
                  if (nextUnit === "hours") {
                    const hours = Math.max(1, Math.min(24, Math.round(values.collection.everyMinutes / 60)))
                    patchValues(curr => ({
                      ...curr,
                      collection: { everyMinutes: hours * 60 },
                    }))
                  }
                }}
              >
                <SelectTrigger aria-label="GitHub sync interval unit" variant="outline" className="w-[108px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="minutes">minutes</SelectItem>
                  <SelectItem value="hours">hours</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <SettingsCardFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!dirty || updateRuntime.isPending}
            onClick={() => {
              setDraft(null)
              setDraftSyncUnit(null)
              setConflictChanges([])
            }}
          >
            Discard
          </Button>
          <Button type="button" size="sm" disabled={!dirty || Boolean(validationError) || updateRuntime.isPending} onClick={handleSave}>
            {updateRuntime.isPending ? "Saving…" : "Save"}
          </Button>
        </SettingsCardFooter>
      </SettingsGroup>

      {/* Advanced runtime settings (closed by default) */}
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
          {/* Inferred cap & per-task model calls */}
          <SettingsGroup title="Call limits">
            <div className="divide-y divide-hairline-subtle">
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <label htmlFor="runtime-inferred-per-hour" className="text-sm font-medium text-foreground">
                    System-inferred Beliefs per hour (0–{values.investigation.beliefsPerHour})
                  </label>
                  {inferredLimit && <DeploymentLimitTag text={inferredLimit} />}
                  {validationError && <p className="text-xs text-destructive">{validationError}</p>}
                </div>
                <Input
                  id="runtime-inferred-per-hour"
                  type="number"
                  min={0}
                  max={1000}
                  value={values.investigation.inferredBeliefsPerHour}
                  disabled={updateRuntime.isPending}
                  onChange={event => {
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      patchValues(curr => ({
                        ...curr,
                        investigation: { ...curr.investigation, inferredBeliefsPerHour: Math.min(1000, Math.round(parsed)) },
                      }))
                    }
                  }}
                  className="w-24 text-right tabular-nums"
                />
              </div>

              <NumberSettingRow
                id="runtime-calls-investigation"
                label="Investigation calls per check"
                min={2}
                max={20}
                value={values.investigation.modelCalls}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, investigation: { ...curr.investigation, modelCalls: next } }))}
              />
              <NumberSettingRow
                id="runtime-calls-challenge"
                label="Skeptic challenge calls per check"
                min={2}
                max={20}
                value={values.challenge.modelCalls}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, challenge: { ...curr.challenge, modelCalls: next } }))}
              />
              <NumberSettingRow
                id="runtime-calls-review"
                label="Review calls per check (always on)"
                min={2}
                max={20}
                value={values.review.modelCalls}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, review: { modelCalls: next } }))}
              />
              <NumberSettingRow
                id="runtime-calls-maintenance"
                label="Maintenance calls per check"
                min={2}
                max={20}
                value={values.maintenance.modelCalls}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, maintenance: { ...curr.maintenance, modelCalls: next } }))}
              />
            </div>
          </SettingsGroup>

          {/* Exploration */}
          <SettingsGroup title="Re-investigate">
            <div className="divide-y divide-hairline-subtle">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="space-y-0.5">
                  <label htmlFor="runtime-exploration-enabled" className="text-sm font-medium text-foreground">
                    Re-investigate older Beliefs
                  </label>
                  {explorationLimit && <DeploymentLimitTag text={explorationLimit} />}
                </div>
                <Switch
                  id="runtime-exploration-enabled"
                  label="Re-investigate older Beliefs"
                  checked={values.exploration.isEnabled}
                  disabled={updateRuntime.isPending}
                  onCheckedChange={checked => patchValues(curr => ({ ...curr, exploration: { ...curr.exploration, isEnabled: checked } }))}
                />
              </div>
              <NumberSettingRow
                id="runtime-exploration-hours"
                label="Check interval (hours)"
                min={1}
                max={168}
                value={values.exploration.everyHours}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, exploration: { ...curr.exploration, everyHours: next } }))}
              />
              <NumberSettingRow
                id="runtime-exploration-beliefs"
                label="Beliefs per check (1–50)"
                min={1}
                max={50}
                value={values.exploration.beliefs}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, exploration: { ...curr.exploration, beliefs: next } }))}
              />
            </div>
          </SettingsGroup>

          {/* Maintenance */}
          <SettingsGroup title="Maintenance">
            <div className="divide-y divide-hairline-subtle">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="space-y-0.5">
                  <label htmlFor="runtime-maint-guidance" className="text-sm font-medium text-foreground">
                    Check new guidance versions
                  </label>
                  {guidanceCheckLimit && <DeploymentLimitTag text={guidanceCheckLimit} />}
                </div>
                <Switch
                  id="runtime-maint-guidance"
                  label="Check new guidance versions"
                  checked={values.maintenance.checksGuidance}
                  disabled={updateRuntime.isPending}
                  onCheckedChange={checked => patchValues(curr => ({ ...curr, maintenance: { ...curr.maintenance, checksGuidance: checked } }))}
                />
              </div>
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="space-y-0.5">
                  <label htmlFor="runtime-maint-samples" className="text-sm font-medium text-foreground">
                    Periodic random sample checks
                  </label>
                  {sampleCheckLimit && <DeploymentLimitTag text={sampleCheckLimit} />}
                </div>
                <Switch
                  id="runtime-maint-samples"
                  label="Periodic random sample checks"
                  checked={values.maintenance.takesSamples}
                  disabled={updateRuntime.isPending}
                  onCheckedChange={checked => patchValues(curr => ({ ...curr, maintenance: { ...curr.maintenance, takesSamples: checked } }))}
                />
              </div>
              <NumberSettingRow
                id="runtime-maint-hours"
                label="Sample interval (hours)"
                min={1}
                max={168}
                value={values.maintenance.everyHours}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, maintenance: { ...curr.maintenance, everyHours: next } }))}
              />
              <NumberSettingRow
                id="runtime-maint-beliefs"
                label="Beliefs per sample (1–50)"
                min={1}
                max={50}
                value={values.maintenance.beliefs}
                disabled={updateRuntime.isPending}
                onChange={next => patchValues(curr => ({ ...curr, maintenance: { ...curr.maintenance, beliefs: next } }))}
              />
            </div>

            <SettingsCardFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!dirty || updateRuntime.isPending}
                onClick={() => {
                  setDraft(null)
                  setDraftSyncUnit(null)
                  setConflictChanges([])
                }}
              >
                Discard
              </Button>
              <Button type="button" size="sm" disabled={!dirty || Boolean(validationError) || updateRuntime.isPending} onClick={handleSave}>
                {updateRuntime.isPending ? "Saving…" : "Save"}
              </Button>
            </SettingsCardFooter>
          </SettingsGroup>
        </CollapsibleContent>
      </Collapsible>

      {/* Reset */}
      <SettingsResetGroup
        description="Restore all runtime schedules, toggles, and call limits to defaults. Any active pause of paid calls stays unchanged."
        disabled={resetRuntime.isPending}
        onReset={() => setResetOpen(true)}
      />

      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset runtime settings to defaults?"
        description="Restores all runtime schedules, toggles, and call limits to the product defaults. Any active pause of paid calls stays unchanged."
        confirmLabel={resetRuntime.isPending ? "Resetting…" : "Reset to defaults"}
        pending={resetRuntime.isPending}
        onConfirm={handleConfirmReset}
      >
        <div className="space-y-1 text-xs text-secondary-text">
          <p>
            Automatic investigation: <strong className="text-foreground">{settings.defaults.investigation.isEnabled ? "On" : "Off"}</strong>
          </p>
          <p>
            Skeptic challenge: <strong className="text-foreground">{settings.defaults.challenge.isEnabled ? "On" : "Off"}</strong>
          </p>
          <p>
            Beliefs per hour: <strong className="text-foreground">{settings.defaults.investigation.beliefsPerHour}</strong>
          </p>
          <p>
            GitHub sync: <strong className="text-foreground">every {settings.defaults.collection.everyMinutes} min</strong>
          </p>
        </div>
      </ConfirmDialog>
    </div>
  )
}

export function DeploymentLimitTag({ text }: { text: string }) {
  return (
    <p className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
      <AlertTriangle aria-hidden="true" className="size-3 flex-none" />
      <span>{text}</span>
    </p>
  )
}

function NumberSettingRow({
  id,
  label,
  min,
  max,
  value,
  disabled,
  onChange,
}: {
  id: string
  label: string
  min: number
  max: number
  value: number
  disabled: boolean
  onChange: (value: number) => void
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5">
      <label htmlFor={id} className="text-xs font-medium text-secondary-text">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={event => {
          const parsed = Number(event.target.value)
          if (Number.isFinite(parsed) && parsed >= min) {
            onChange(Math.min(max, Math.round(parsed)))
          }
        }}
        className="w-24 text-right tabular-nums"
      />
    </div>
  )
}
