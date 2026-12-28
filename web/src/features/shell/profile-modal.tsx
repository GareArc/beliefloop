import { Authentication } from "@beliefloop/contracts/http"
import { useState } from "react"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { MemberAvatar } from "@/components/domain/member-avatar"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { useUiStore } from "@/store/ui"

export function ProfileModal() {
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)
  const showToast = useUiStore(state => state.showToast)

  const open = activeModal === "profile"
  const { session, member } = useViewer()
  const profileQuery = useApiQuery("getProfile", undefined, { enabled: open && Boolean(session) })
  const updateProfile = useApiMutation("updateProfile")

  const [draftDisplayName, setDraftDisplayName] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState<string | null>(null)

  if (!open || !session || !member) return null

  const isSimulated = session.authentication === Authentication.Simulated
  const displayName = draftDisplayName ?? profileQuery.data?.displayName ?? ""
  const title = draftTitle ?? profileQuery.data?.member.title ?? member.title ?? ""

  const closeModal = () => {
    setDraftDisplayName(null)
    setDraftTitle(null)
    setActiveModal(null)
  }

  const handleSave = () => {
    updateProfile.mutate(
      {
        body: {
          displayName: displayName.trim() || null,
          title: title.trim() || null,
        },
      },
      {
        onSuccess: () => {
          showToast("Profile updated")
          closeModal()
        },
      },
    )
  }

  return (
    <Modal open onOpenChange={next => !next && closeModal()} title="Profile" locked={updateProfile.isPending}>
      <ModalBody className="flex flex-col gap-5">
        <div className="flex items-center gap-3 rounded-[10px] border border-hairline bg-inset p-3.5">
          <MemberAvatar member={member} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">{member.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {member.email ?? (isSimulated ? "Simulated member" : member.id)} · {member.role === "admin" ? "Admin" : "Member"}
            </p>
          </div>
        </div>

        {isSimulated ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Profile editing is disabled for simulated members in fixture or replay mode. Switch viewers from the workspace menu in the top-left corner.
          </p>
        ) : (
          <div className="space-y-4">
            <Field
              label="Display name"
              htmlFor="profile-display-name"
              hint={profileQuery.data?.googleName ? `Leave empty to use Google name (${profileQuery.data.googleName}).` : undefined}
            >
              <Input
                id="profile-display-name"
                maxLength={80}
                placeholder={profileQuery.data?.googleName ?? member.name}
                value={displayName}
                onChange={e => setDraftDisplayName(e.target.value)}
              />
            </Field>
            <Field label="Title" htmlFor="profile-title" hint="Shown next to your name in the directory and sidebar.">
              <Input id="profile-title" maxLength={80} placeholder="e.g. Product Lead" value={title} onChange={e => setDraftTitle(e.target.value)} />
            </Field>
          </div>
        )}

        {profileQuery.data?.lastSignedInAt && (
          <p className="text-xs text-muted-foreground">
            Last signed in <RelativeTime value={profileQuery.data.lastSignedInAt} />
          </p>
        )}

        <ApiErrorBanner error={profileQuery.error ?? updateProfile.error} />
      </ModalBody>

      <ModalFooter>
        <Button variant="ghost" onClick={closeModal} disabled={updateProfile.isPending}>
          {isSimulated ? "Close" : "Cancel"}
        </Button>
        {!isSimulated && (
          <Button onClick={handleSave} disabled={updateProfile.isPending}>
            {updateProfile.isPending ? "Saving…" : "Save changes"}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  )
}
