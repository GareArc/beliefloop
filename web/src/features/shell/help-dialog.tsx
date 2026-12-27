import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { useUiStore } from "@/store/ui"

const FAQ_ITEMS = [
  {
    q: "Why can't a resolved finding be edited or reopened?",
    a: "Each finding can be resolved once. Submitting a resolution freezes the conclusion and full discussion transcript so later judgments have an immutable record. When rules change later, a new pull request or document triggers a fresh check.",
  },
  {
    q: "What if conclusion processing reports 'No new belief' or 'Failed'?",
    a: "'No new belief' means the recorded conclusion contained no new rule to save—your words remain preserved. If processing failed transiently, any member can retry from the resolution card without reopening the finding.",
  },
  {
    q: "How are Beliefs updated over time?",
    a: "Beliefs are immutable. Rather than overwriting a claim in place, a correction creates a new Active Belief and retires the old one with a retirement reason and replacement link.",
  },
  {
    q: "What does an empty Inbox or idle investigation mean?",
    a: "Neither proves that everything agrees. Pending internal reviews are not shown here, and zero findings is a valid outcome.",
  },
] as const

const SHORTCUTS = [
  ["Global search", "⌘ / Ctrl + K"],
  ["Toggle sidebar", "["],
  ["Next / previous item", "↓ / ↑ or J / K"],
  ["Close current layer", "Esc"],
  ["Help & shortcuts", "?"],
] as const

export function HelpDialog() {
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)

  if (activeModal !== "help") return null

  return (
    <Modal open onOpenChange={open => !open && setActiveModal(null)} title="Help & keyboard shortcuts">
      <ModalBody className="flex flex-col gap-5">
        <Accordion type="single" collapsible defaultValue={FAQ_ITEMS[0].q}>
          {FAQ_ITEMS.map(item => (
            <AccordionItem key={item.q} value={item.q}>
              <AccordionTrigger>{item.q}</AccordionTrigger>
              <AccordionContent>{item.a}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>

        <div className="space-y-2 border-t border-hairline pt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Keyboard shortcuts</h3>
          <div className="space-y-2">
            {SHORTCUTS.map(([action, shortcut]) => (
              <div key={action} className="flex items-center justify-between text-sm text-secondary-text">
                <span>{action}</span>
                <kbd className="rounded-[5px] border border-hairline bg-inset px-2 py-0.5 font-mono text-xs text-foreground">{shortcut}</kbd>
              </div>
            ))}
          </div>
        </div>
      </ModalBody>
    </Modal>
  )
}
