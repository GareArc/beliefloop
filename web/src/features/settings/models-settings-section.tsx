import { ApiErrorCode, type ModelSettings } from "@beliefloop/contracts/http"
import { useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { ModelProvidersPanel } from "@/features/model-providers/model-providers-panel"
import { ModelsAdvancedSection } from "@/features/settings/models-advanced-section"
import { describeModelServerChanges } from "@/features/settings/settings-helpers"
import { ConflictNotice, SettingsResetGroup } from "@/features/settings/settings-shared"
import { useUiStore } from "@/store/ui"

export function ModelsSettingsSection() {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const settingsQuery = useApiQuery("getModelSettings")
  const resetSettings = useApiMutation("resetModelSettings")

  const [conflictChanges, setConflictChanges] = useState<string[]>([])
  const [resetOpen, setResetOpen] = useState(false)
  const [resetKeepKeys, setResetKeepKeys] = useState(false)

  const settings = settingsQuery.data
  const readOnly = settings ? !settings.canChange : true

  const refreshAndShowConflict = async (snapshot: ModelSettings) => {
    const refreshed = await settingsQuery.refetch()
    if (refreshed.data) {
      setConflictChanges(describeModelServerChanges(snapshot, refreshed.data))
    } else {
      setConflictChanges(["Another Admin updated model settings. Reloaded latest values."])
    }
  }

  const handleConfirmReset = () => {
    if (!settings) return
    const snapshot = settings
    setConflictChanges([])
    resetSettings.mutate(
      {
        body: {
          expectedVersion: settings.version,
          keepKeys: resetKeepKeys,
        },
      },
      {
        onSuccess: () => {
          setResetOpen(false)
          setResetKeepKeys(false)
          showToast("Model settings reset to defaults")
        },
        onError: error => {
          setResetOpen(false)
          if (hasCode(error, ApiErrorCode.Conflict)) {
            void refreshAndShowConflict(snapshot)
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const addressWillChangeOnReset = (settings?.providers ?? []).some(provider => provider.baseUrl !== provider.builtInBaseUrl && provider.credential.isSet)

  return (
    <div className="flex flex-col gap-6">
      <ConflictNotice changes={conflictChanges} onDismiss={() => setConflictChanges([])} />

      <ModelProvidersPanel />

      {settings && <ModelsAdvancedSection settings={settings} readOnly={readOnly} onConflict={snapshot => void refreshAndShowConflict(snapshot)} />}

      {settings && !readOnly && (
        <SettingsResetGroup
          description="Restore default models, task assignments, provider addresses, and concurrency. Stored API keys and custom prices are kept."
          disabled={resetSettings.isPending}
          onReset={() => setResetOpen(true)}
        />
      )}

      {settings && (
        <ConfirmDialog
          open={resetOpen}
          onOpenChange={open => {
            setResetOpen(open)
            if (!open) setResetKeepKeys(false)
          }}
          title="Reset model settings to defaults?"
          description="Restores the default model, task assignments, provider addresses, and concurrency to server defaults. Stored API keys and custom prices are kept."
          confirmLabel={resetSettings.isPending ? "Resetting…" : "Reset to defaults"}
          pending={resetSettings.isPending}
          confirmDisabled={addressWillChangeOnReset && !resetKeepKeys}
          onConfirm={handleConfirmReset}
        >
          <div className="space-y-1.5 text-xs text-secondary-text">
            <p>
              Built-in default: <code className="font-mono text-foreground">{settings.generation.builtIn}</code>
            </p>
            <p>
              Concurrent calls: <code className="font-mono text-foreground">{settings.concurrentCalls.builtIn}</code>
            </p>
            {addressWillChangeOnReset && (
              <label
                htmlFor="models-reset-keep-keys"
                className="mt-2 flex cursor-pointer items-start gap-2 border-t border-hairline-subtle pt-2 text-foreground"
              >
                <Checkbox
                  id="models-reset-keep-keys"
                  checked={resetKeepKeys}
                  onCheckedChange={checked => setResetKeepKeys(checked === true)}
                  className="mt-0.5"
                />
                <span>Confirm sending stored API keys to the default provider addresses</span>
              </label>
            )}
          </div>
        </ConfirmDialog>
      )}
    </div>
  )
}
