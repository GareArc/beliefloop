import { ExecutionMode } from "@beliefloop/contracts/http"
import { useApiQuery } from "@/api/hooks"

const LABEL = { [ExecutionMode.Live]: "Live", [ExecutionMode.Fixture]: "Fixture", [ExecutionMode.Replay]: "Replay" }

// Says when the screen shows no live results, and shows the note that a server gives about itself. An ordinary live run
// has neither, so nothing is rendered. Place it once, above everything else.
export function ModeBanner() {
  const { data: session } = useApiQuery("getSession")
  if (!session || (session.mode === ExecutionMode.Live && session.modeNote === null)) return null
  return (
    <p role="status" data-mode={session.mode} className="border-b border-tension/40 bg-tension/10 px-4 py-1.5 text-center text-xs text-foreground">
      <strong>{LABEL[session.mode]}</strong> {session.modeNote}
    </p>
  )
}
