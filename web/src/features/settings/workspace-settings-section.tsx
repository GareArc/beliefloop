import { ApiErrorCode, type WorkspaceView } from "@beliefloop/contracts/http"
import { Loader2 } from "lucide-react"
import { useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { describeWorkspaceServerChanges } from "@/features/settings/settings-helpers"
import { ConflictNotice, SettingsCardFooter, SettingsGroup, SettingsResetGroup } from "@/features/settings/settings-shared"
import { useUiStore } from "@/store/ui"

export function WorkspaceSettingsSection() {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const workspaceQuery = useApiQuery("getWorkspace")
  const updateWorkspace = useApiMutation("updateWorkspace")
  const resetWorkspace = useApiMutation("resetWorkspace")

  const [draftName, setDraftName] = useState<string | null>(null)
  const [draftDescription, setDraftDescription] = useState<string | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [conflictChanges, setConflictChanges] = useState<string[]>([])

  const workspace = workspaceQuery.data

  if (workspaceQuery.isLoading && !workspace) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>Loading workspace settings…</span>
      </div>
    )
  }

  if (!workspace) {
    return <ApiErrorBanner error={workspaceQuery.error} onRetry={() => void workspaceQuery.refetch()} />
  }

  const name = draftName ?? workspace.name
  const description = draftDescription ?? workspace.description ?? ""
  const trimmedName = name.trim()
  const normalizedDesc = description.trim() || null
  const dirty = trimmedName !== workspace.name || normalizedDesc !== workspace.description

  const handleConflict = async (snapshot: WorkspaceView) => {
    const refreshed = await workspaceQuery.refetch()
    if (refreshed.data) {
      setConflictChanges(describeWorkspaceServerChanges(snapshot, refreshed.data))
    } else {
      setConflictChanges(["Another Admin updated workspace settings. Reloaded latest version."])
    }
  }

  const handleSave = () => {
    if (!trimmedName) return
    const snapshot = workspace
    setConflictChanges([])
    updateWorkspace.mutate(
      {
        body: {
          expectedVersion: workspace.version,
          name: trimmedName,
          description: normalizedDesc,
        },
      },
      {
        onSuccess: () => {
          setDraftName(null)
          setDraftDescription(null)
          showToast("Workspace settings saved")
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
    const snapshot = workspace
    setConflictChanges([])
    resetWorkspace.mutate(
      { body: { expectedVersion: workspace.version } },
      {
        onSuccess: () => {
          setDraftName(null)
          setDraftDescription(null)
          setResetOpen(false)
          showToast("Workspace settings reset to defaults")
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

  return (
    <div className="flex flex-col gap-6">
      <ConflictNotice changes={conflictChanges} onDismiss={() => setConflictChanges([])} />

      <SettingsGroup title="General">
        <div className="flex flex-col gap-4 p-4">
          <Field label="Name" htmlFor="workspace-name-input">
            <Input
              id="workspace-name-input"
              type="text"
              maxLength={80}
              value={name}
              onChange={event => setDraftName(event.target.value)}
              disabled={updateWorkspace.isPending}
            />
          </Field>

          <Field label="Description" htmlFor="workspace-description-input">
            <Textarea
              id="workspace-description-input"
              rows={4}
              maxLength={500}
              placeholder="Optional summary of teams and products covered by this workspace…"
              value={description}
              onChange={event => setDraftDescription(event.target.value)}
              disabled={updateWorkspace.isPending}
            />
          </Field>
        </div>

        <SettingsCardFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!dirty || updateWorkspace.isPending}
            onClick={() => {
              setDraftName(null)
              setDraftDescription(null)
              setConflictChanges([])
            }}
          >
            Discard
          </Button>
          <Button type="button" size="sm" disabled={!dirty || !trimmedName || updateWorkspace.isPending} onClick={handleSave}>
            {updateWorkspace.isPending ? "Saving…" : "Save"}
          </Button>
        </SettingsCardFooter>
      </SettingsGroup>

      <SettingsResetGroup
        description="Restore the default workspace name and description from this installation."
        disabled={resetWorkspace.isPending}
        onReset={() => setResetOpen(true)}
      />

      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset workspace name and description?"
        description="Restores the default name and description from this installation."
        confirmLabel={resetWorkspace.isPending ? "Resetting…" : "Reset to defaults"}
        pending={resetWorkspace.isPending}
        onConfirm={handleConfirmReset}
      >
        <div className="space-y-1 text-xs text-secondary-text">
          <p>
            Name: <strong className="text-foreground">{workspace.defaults.name}</strong>
          </p>
          <p>
            Description: <strong className="text-foreground">{workspace.defaults.description ?? "(empty)"}</strong>
          </p>
        </div>
      </ConfirmDialog>
    </div>
  )
}
