import type { TicketDetail } from "@beliefloop/contracts/http"
import { Lock } from "lucide-react"
import { useState } from "react"
import { useApiMutation, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { MemberAvatar } from "@/components/domain/member-avatar"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { ErrorText, Field, Textarea } from "@/components/ui/input"
import { useUiStore } from "@/store/ui"

export function ResolveModal({
  ticket,
  initialConclusion,
  open,
  onOpenChange,
  onResolved,
}: {
  ticket: TicketDetail
  initialConclusion: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onResolved: () => void
}) {
  const { member } = useViewer()
  const resolveTicket = useApiMutation("resolveTicket")
  const showToast = useUiStore(state => state.showToast)

  const [conclusion, setConclusion] = useState(initialConclusion)
  const [validationError, setValidationError] = useState("")

  if (!open) return null

  const topicLabel = ticket.finding.topics.map(t => t.name).join(" · ")

  const handleSubmit = () => {
    const trimmed = conclusion.trim()
    if (!trimmed) {
      setValidationError("Enter a clear conclusion before resolving this finding.")
      return
    }
    resolveTicket.mutate(
      { params: { ticketId: ticket.finding.id }, body: { conclusion: trimmed } },
      {
        onSuccess: () => {
          showToast(`Resolved ${ticket.finding.displayId} — processing conclusion…`)
          onResolved()
          onOpenChange(false)
        },
      },
    )
  }

  return (
    <Modal open onOpenChange={onOpenChange} title="Resolve & confirm conclusion" locked={resolveTicket.isPending}>
      <ModalBody className="flex flex-col gap-4">
        <div className="flex flex-col gap-1 rounded-[8px] border border-hairline bg-background px-3.5 py-3">
          <span className="font-mono text-xs text-muted-foreground">
            {ticket.finding.displayId}
            {topicLabel ? ` · ${topicLabel}` : ""}
          </span>
          <strong className="text-sm font-semibold leading-snug text-foreground">{ticket.finding.question}</strong>
        </div>

        <div className="flex items-start gap-2.5 rounded-[8px] border border-hairline-subtle bg-inset px-3.5 py-2.5 text-xs leading-relaxed text-secondary-text">
          <Lock aria-hidden="true" className="mt-0.5 size-4 flex-none text-muted-foreground" />
          <span>
            Resolving freezes this discussion and conclusion permanently. This finding cannot be reopened. Clear rules stated here will be processed into
            asserted team Beliefs.
          </span>
        </div>

        <Field
          label="Final conclusion"
          htmlFor="resolve-conclusion-input"
          required
          hint="State the decision and its explicit scope (e.g. which clients, services, or environments it covers)."
        >
          <Textarea
            id="resolve-conclusion-input"
            data-initial=""
            rows={4}
            disabled={resolveTicket.isPending}
            placeholder="e.g. The web gateway must accept uploads of up to 50 MB for all clients, matching the upload rule."
            value={conclusion}
            onChange={event => {
              setConclusion(event.target.value)
              setValidationError("")
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                handleSubmit()
              }
            }}
          />
        </Field>
        <ErrorText>{validationError}</ErrorText>
        <ApiErrorBanner error={resolveTicket.error} />
      </ModalBody>

      <ModalFooter>
        {member && (
          <span className="mr-auto inline-flex items-center gap-2 text-xs text-secondary-text">
            <MemberAvatar member={member} size="xs" />
            <span>{member.name}</span>
          </span>
        )}
        <Button variant="outline" disabled={resolveTicket.isPending} onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={resolveTicket.isPending} onClick={handleSubmit}>
          {resolveTicket.isPending ? "Resolving…" : "Resolve for good"}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
