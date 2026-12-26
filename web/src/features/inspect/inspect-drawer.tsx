import { type BeliefRef, beliefKey, type SourceRef } from "@contracts"
import { displayId } from "@contracts/http"
import { Loader2 } from "lucide-react"
import { useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { BeliefStateBadge, ConfidenceBadge, KindBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

function BeliefQuickInspect({ beliefRef }: { beliefRef: BeliefRef }) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const query = useApiQuery("getBelief", { params: { beliefKey: beliefRef } })
  const data = query.data

  return (
    <ModalBody className="flex flex-col gap-5">
      <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />
      {query.isLoading && !data && (
        <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading Belief…</span>
        </div>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono font-semibold text-foreground">
              {data.displayId}@{data.belief.revision}
            </span>
            <span>·</span>
            <KindBadge kind={data.belief.kind} />
            <span>·</span>
            <BeliefStateBadge state={data.belief.state} />
            <span>·</span>
            <ConfidenceBadge confidence={data.belief.confidence} compact />
          </div>

          <div className="space-y-1.5">
            <h3 className="text-base font-semibold leading-snug text-foreground">{data.belief.claim}</h3>
            <p className="text-xs text-muted-foreground">
              {data.belief.subject} · {data.belief.aspect} · <RelativeTime value={data.belief.recorded_at} />
            </p>
          </div>

          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
            <dt className="text-muted-foreground">Scope</dt>
            <dd className="text-foreground">{data.belief.scope}</dd>
            <dt className="text-muted-foreground">Basis</dt>
            <dd className="text-secondary-text">{data.belief.basis.reason}</dd>
          </dl>

          {data.belief.retirement_reason && (
            <div className="rounded-[8px] border border-hairline bg-inset p-3 text-xs text-secondary-text">
              <strong className="text-foreground">Retired: </strong>
              {data.belief.retirement_reason}
            </div>
          )}

          {data.sources.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-foreground">Sources</h4>
              <div className="flex flex-col gap-1">
                {data.sources.map(src => (
                  <button
                    key={`${src.ref.source_id}:${src.ref.locator ?? ""}`}
                    type="button"
                    onClick={() => pushInspect({ type: "source", ref: src.ref })}
                    className="cursor-pointer truncate text-left text-xs text-purple underline-offset-2 hover:underline"
                  >
                    {src.source?.origin.location ?? src.displayId}
                    {src.ref.locator ? ` · ${src.ref.locator}` : ""}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </ModalBody>
  )
}

function SourceQuickInspect({ sourceRef }: { sourceRef: SourceRef }) {
  const fragmentQuery = useApiQuery("getSourceFragment", {
    params: { sourceId: sourceRef.source_id },
    query: { ...(sourceRef.locator ? { locator: sourceRef.locator } : {}), context: 8 },
  })
  const data = fragmentQuery.data

  return (
    <ModalBody className="flex flex-col gap-4">
      <ApiErrorBanner error={fragmentQuery.error} onRetry={() => void fragmentQuery.refetch()} />
      {fragmentQuery.isLoading && !data && (
        <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading source capture…</span>
        </div>
      )}
      {data && (
        <>
          <div className="space-y-1">
            <p className="break-all font-mono text-xs font-medium text-foreground">{data.source.origin.location}</p>
            <p className="text-xs text-muted-foreground">
              {data.source.media_type} · {data.lineCount} line(s) · Captured <RelativeTime value={data.source.captured_at} />
            </p>
          </div>
          <div className="overflow-x-auto rounded-[8px] border border-hairline-subtle bg-inset py-2 font-mono text-xs">
            {data.lines.map(line => (
              <div
                key={line.number}
                className={cn(
                  "grid grid-cols-[40px_minmax(0,1fr)] gap-3 px-3 py-0.5 leading-relaxed",
                  line.isCited ? "bg-accent font-semibold text-purple" : "text-secondary-text",
                )}
              >
                <span className="select-none text-right text-muted-foreground tabular-nums">{line.number}</span>
                <code className="whitespace-pre-wrap break-words">{line.text || " "}</code>
              </div>
            ))}
          </div>
        </>
      )}
    </ModalBody>
  )
}

function AnalysisQuickInspect({ operationId }: { operationId: string }) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const query = useApiQuery("getJudgment", { params: { operationId } })
  const data = query.data

  return (
    <ModalBody className="flex flex-col gap-4">
      <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />
      {query.isLoading && !data && (
        <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading analysis…</span>
        </div>
      )}
      {data && (
        <>
          <div className="space-y-1">
            <p className="font-mono text-xs font-semibold text-purple">{data.summary.displayId}</p>
            <p className="text-sm font-medium text-foreground">{data.summary.headline ?? data.summary.operationId}</p>
            <p className="text-xs text-muted-foreground">
              {data.summary.seeds} seed(s) · {data.runs.length} run(s) · <RelativeTime value={data.summary.recordedAt} />
            </p>
          </div>
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-foreground">Seeds</h4>
            {data.results.map(res => (
              <div key={beliefKey(res.seed)} className="rounded-[8px] border border-hairline bg-inset p-3 text-xs">
                <button
                  type="button"
                  onClick={() => pushInspect({ type: "belief", ref: res.seed })}
                  className="cursor-pointer font-mono font-semibold text-purple underline-offset-2 hover:underline"
                >
                  {displayId("B", res.seed.belief_id)}@{res.seed.revision}
                </button>
                {res.belief && <p className="mt-1 text-foreground">{res.belief.claim}</p>}
                <p className="mt-1 text-muted-foreground">
                  Status: {res.status}
                  {res.assessment ? ` · ${res.assessment}` : ""} · {res.outputs.length} output(s)
                </p>
              </div>
            ))}
          </div>
        </>
      )}
    </ModalBody>
  )
}

export function InspectDrawer() {
  const inspectStack = useUiStore(state => state.inspectStack)
  const popInspect = useUiStore(state => state.popInspect)
  const clearInspect = useUiStore(state => state.clearInspect)

  const current = inspectStack[inspectStack.length - 1]
  if (!current) return null

  const title =
    current.type === "belief"
      ? `Belief · ${displayId("B", current.ref.belief_id)}@${current.ref.revision}`
      : current.type === "source"
        ? `Source · ${displayId("S", current.ref.source_id)}`
        : `Analysis · ${displayId("J", current.operationId)}`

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
      {current.type === "belief" && <BeliefQuickInspect key={beliefKey(current.ref)} beliefRef={current.ref} />}
      {current.type === "source" && <SourceQuickInspect key={`${current.ref.source_id}:${current.ref.locator ?? ""}`} sourceRef={current.ref} />}
      {current.type === "analysis" && <AnalysisQuickInspect key={current.operationId} operationId={current.operationId} />}
    </Modal>
  )
}
