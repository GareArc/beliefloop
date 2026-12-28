import { beliefKey } from "@beliefloop/contracts"
import { displayId } from "@beliefloop/contracts/http"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { AnalysisInspectView } from "@/features/inspect/analysis-inspect-view"
import { SourceInspectView } from "@/features/inspect/source-inspect-view"
import { BeliefDetailView } from "@/features/knowledge/belief-detail-view"
import { useUiStore } from "@/store/ui"

export function InspectDrawer() {
  const inspectStack = useUiStore(state => state.inspectStack)
  const popInspect = useUiStore(state => state.popInspect)
  const clearInspect = useUiStore(state => state.clearInspect)

  const current = inspectStack[inspectStack.length - 1]
  if (!current) return null

  const title =
    current.type === "belief"
      ? `Belief · ${displayId("B", current.ref.belief_id)}`
      : current.type === "source"
        ? `Source · ${displayId("S", current.ref.source_id)}`
        : `Analysis · ${displayId("J", current.operationId)}`

  const entryKey =
    current.type === "belief"
      ? `b:${beliefKey(current.ref)}`
      : current.type === "source"
        ? `s:${current.ref.source_id}:${current.ref.locator ?? ""}`
        : `a:${current.operationId}`

  return (
    <Modal
      open
      onOpenChange={open => {
        if (!open) popInspect()
      }}
      title={title}
      modalStyle="sheet-right"
      back={inspectStack.length > 1}
      onBack={popInspect}
      onCloseAll={clearInspect}
    >
      <ModalBody key={`${inspectStack.length}:${entryKey}`}>
        {current.type === "belief" && <BeliefDetailView key={beliefKey(current.ref)} beliefRef={current.ref} inDrawer />}
        {current.type === "source" && <SourceInspectView key={`${current.ref.source_id}:${current.ref.locator ?? ""}`} sourceRef={current.ref} />}
        {current.type === "analysis" && <AnalysisInspectView key={current.operationId} operationId={current.operationId} />}
      </ModalBody>
    </Modal>
  )
}
