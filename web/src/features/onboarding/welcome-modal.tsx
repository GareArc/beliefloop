import { Authentication, ProfileField } from "@beliefloop/contracts/http"
import { ArrowRight, BookOpen, Inbox, ShieldCheck } from "lucide-react"
import { useState } from "react"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Brand } from "@/components/domain/brand"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { useUiStore } from "@/store/ui"

export function WelcomeModal() {
  const { session, member } = useViewer()
  const needsWelcome = Boolean(session && session.onboardedAt === null)
  const onboarding = useApiQuery("getOnboarding", undefined, { enabled: needsWelcome })
  const acknowledge = useApiMutation("acknowledgeOnboarding")
  const updateProfile = useApiMutation("updateProfile")
  const showToast = useUiStore(state => state.showToast)

  const [displayName, setDisplayName] = useState("")
  const [title, setTitle] = useState("")

  if (!needsWelcome || !session || !member) return null
  if (onboarding.data && !onboarding.data.isFirstVisit) return null

  const isSimulated = session.authentication === Authentication.Simulated
  const missingTitle = onboarding.data?.missingProfileFields.includes(ProfileField.Title) ?? false
  const busy = acknowledge.isPending || updateProfile.isPending

  const handleContinue = async () => {
    try {
      if (!isSimulated && (displayName.trim() || title.trim())) {
        await updateProfile.mutateAsync({
          body: {
            ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
            ...(title.trim() ? { title: title.trim() } : {}),
          },
        })
      }
      await acknowledge.mutateAsync({ body: {} })
      showToast(`Welcome to ${session.workspace.name}`)
    } catch {
      // Errors render inline via ApiErrorBanner
    }
  }

  return (
    <Modal
      open
      onOpenChange={open => {
        if (!open && !busy) {
          acknowledge.mutate({ body: {} })
        }
      }}
      title={
        <span className="inline-flex items-center gap-2.5">
          <Brand width={26} height={20} surface="var(--card)" />
          <span>Welcome to {session.workspace.name}</span>
        </span>
      }
      locked={busy}
    >
      <ModalBody className="flex flex-col gap-5">
        <p className="text-sm leading-relaxed text-secondary-text">
          Hi {member.name}. BeliefLoop compares code changes and team documents against recorded Beliefs so the team can resolve meaningful gaps with traceable
          evidence.
        </p>

        <ul className="space-y-3 rounded-[10px] border border-hairline bg-inset p-4 text-xs leading-relaxed text-secondary-text">
          <li className="flex items-start gap-2.5">
            <Inbox aria-hidden="true" className="mt-0.5 size-4 flex-none text-purple" />
            <span>
              <strong className="font-semibold text-foreground">Inbox & All findings:</strong> Review priority questions, discuss with citations, and record one
              final resolution that feeds back into future checks.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <BookOpen aria-hidden="true" className="mt-0.5 size-4 flex-none text-observed" />
            <span>
              <strong className="font-semibold text-foreground">Knowledge:</strong> Browse immutable Active and Retired Beliefs linked directly to their
              original source lines and replacement history.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 flex-none text-inferred" />
            <span>
              <strong className="font-semibold text-foreground">Personal state:</strong> Read status and pinned Topics are personal to you. Shared workspace
              setup is managed separately by Admins.
            </span>
          </li>
        </ul>

        {!isSimulated && missingTitle && (
          <div className="space-y-3 border-t border-hairline-subtle pt-4">
            <p className="text-xs font-medium text-muted-foreground">Optional profile details (you can update these anytime)</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Display name" htmlFor="welcome-display-name">
                <Input id="welcome-display-name" placeholder={member.name} maxLength={80} value={displayName} onChange={e => setDisplayName(e.target.value)} />
              </Field>
              <Field label="Role / title" htmlFor="welcome-title">
                <Input id="welcome-title" placeholder="e.g. Staff Engineer" maxLength={80} value={title} onChange={e => setTitle(e.target.value)} />
              </Field>
            </div>
          </div>
        )}

        <ApiErrorBanner error={updateProfile.error ?? acknowledge.error} />
      </ModalBody>

      <ModalFooter>
        <Button onClick={() => void handleContinue()} disabled={busy}>
          <span>{busy ? "Saving…" : "Enter workbench"}</span>
          {!busy && <ArrowRight aria-hidden="true" className="size-4" />}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
