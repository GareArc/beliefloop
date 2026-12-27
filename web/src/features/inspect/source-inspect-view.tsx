import { beliefKey, type SourceRef } from "@contracts"
import { useNavigate } from "@tanstack/react-router"
import { ChevronRight, Copy, Loader2, Scissors } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { DeliveryBadge, KindBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { formatLocator, formatSourceLocation } from "@/features/findings/evidence-tree"
import { copyToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

function sourceKindMeta(mediaType: string, location: string): { label: string; toneClass: string } {
  if (mediaType === "text/x-diff" || location.includes("/pull/")) {
    return { label: "Pull request diff", toneClass: "text-blue" }
  }
  if (location.startsWith("human:")) {
    return { label: "Resolution transcript", toneClass: "text-blue" }
  }
  if (mediaType === "text/markdown" || location.startsWith("document:")) {
    return { label: "Document capture", toneClass: "text-violet" }
  }
  return { label: "Captured source", toneClass: "text-secondary-text" }
}

function formatMediaTypeLabel(mediaType: string): string {
  switch (mediaType) {
    case "text/x-diff":
      return "Unified diff"
    case "text/markdown":
      return "Markdown"
    case "text/plain":
      return "Plain text"
    default:
      return mediaType
  }
}

export function SourceInspectView({ sourceRef }: { sourceRef: SourceRef }) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const clearInspect = useUiStore(state => state.clearInspect)
  const showToast = useUiStore(state => state.showToast)

  const [contextLines, setContextLines] = useState(20)
  const codeFrameRef = useRef<HTMLDivElement>(null)

  const detailQuery = useApiQuery("getSource", { params: { sourceId: sourceRef.source_id } })
  const fragmentQuery = useApiQuery("getSourceFragment", {
    params: { sourceId: sourceRef.source_id },
    query: { ...(sourceRef.locator ? { locator: sourceRef.locator } : {}), context: contextLines },
  })

  const detail = detailQuery.data
  const fragment = fragmentQuery.data
  const source = detail?.source ?? fragment?.source ?? null
  const isDiff = source?.media_type === "text/x-diff"
  const linesCount = fragment?.lines.length ?? 0

  // Smoothly scroll first cited line into view once lines render
  useEffect(() => {
    if (linesCount === 0) return
    const target = codeFrameRef.current?.querySelector<HTMLElement>("[data-cited='true']")
    if (!target) return
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" })
    })
  }, [linesCount])

  const handleCopyText = async () => {
    if (!fragment) return
    const text = fragment.lines.map(l => l.text).join("\n")
    const ok = await copyToClipboard(text)
    showToast(ok ? "Copied captured lines" : "Unable to copy in this environment")
  }

  const kindMeta = source ? sourceKindMeta(source.media_type, source.origin.location) : null
  const locatorLabel = formatLocator(sourceRef.locator)

  return (
    <div className="flex flex-col gap-5 text-secondary-text">
      <ApiErrorBanner error={detailQuery.error ?? fragmentQuery.error} onRetry={() => void fragmentQuery.refetch()} />

      {!source && (detailQuery.isLoading || fragmentQuery.isLoading) && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading source capture…</span>
        </div>
      )}

      {source && (
        <>
          {/* Source heading + kind pill + copy button */}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-foreground">{formatSourceLocation(source.origin.location, source.id)}</h2>
                {kindMeta && (
                  <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", kindMeta.toneClass)}>
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                    <span>{kindMeta.label}</span>
                  </span>
                )}
              </div>
              <p className="break-all font-mono text-xs text-muted-foreground">{source.origin.location}</p>
            </div>
            {fragment && (
              <Button variant="ghost" size="sm" onClick={() => void handleCopyText()}>
                <Copy aria-hidden="true" className="size-3.5" />
                <span>Copy</span>
              </Button>
            )}
          </div>

          {/* Locator bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--primary)_26%,transparent)] bg-background px-3 py-2 text-xs">
            <span className="text-secondary-text">
              {locatorLabel ? (
                <>
                  Cited range: <strong className="font-mono font-semibold text-purple">{locatorLabel}</strong>
                </>
              ) : (
                <span>Whole capture cited (no line range specified)</span>
              )}
            </span>
            {fragment && (
              <span className="tabular-nums text-muted-foreground">
                Showing {fragment.lines.length} of {fragment.lineCount} line(s)
              </span>
            )}
          </div>

          {/* Line-numbered capture viewer */}
          {fragment && (
            <div className="space-y-2">
              <div ref={codeFrameRef} className="overflow-x-auto rounded-[8px] border border-hairline-subtle bg-inset py-2.5 font-mono text-[0.8125rem]">
                {fragment.lines.map(line => {
                  const diffTone =
                    !line.isCited && isDiff
                      ? line.text.startsWith("+") && !line.text.startsWith("+++")
                        ? "bg-[color-mix(in_srgb,var(--green)_12%,transparent)]"
                        : line.text.startsWith("-") && !line.text.startsWith("---")
                          ? "bg-[color-mix(in_srgb,var(--destructive)_12%,transparent)]"
                          : ""
                      : ""
                  return (
                    <div
                      key={line.number}
                      data-cited={line.isCited}
                      className={cn(
                        "grid grid-cols-[44px_minmax(0,1fr)] gap-3 px-3 py-0.5 leading-relaxed",
                        line.isCited ? "bg-accent font-semibold text-purple" : cn("text-secondary-text", diffTone),
                      )}
                    >
                      <span className="select-none text-right text-xs text-muted-foreground tabular-nums">{line.number}</span>
                      <code className="whitespace-pre-wrap break-words">{line.text || " "}</code>
                    </div>
                  )
                })}
              </div>

              {!fragment.isComplete && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-hairline bg-background px-3 py-2 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Scissors aria-hidden="true" className="size-3.5" />
                    <span>Excerpt truncated around cited lines.</span>
                  </span>
                  {contextLines < 100 && (
                    <Button size="sm" variant="ghost" onClick={() => setContextLines(100)} className="min-h-6 px-2 text-xs text-purple">
                      Expand context
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Source metadata */}
          <section aria-label="Source metadata" className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-foreground">Source details</h3>
            <dl className="divide-y divide-hairline-subtle text-[0.8125rem]">
              <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2 first:pt-0">
                <dt className="text-muted-foreground">Origin</dt>
                <dd className="break-all text-foreground">{source.origin.location}</dd>
              </div>
              {source.origin.version && (
                <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2">
                  <dt className="text-muted-foreground">Version</dt>
                  <dd className="font-mono text-xs text-secondary-text">{source.origin.version}</dd>
                </div>
              )}
              <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2">
                <dt className="text-muted-foreground">Captured</dt>
                <dd className="text-foreground">
                  <RelativeTime value={source.captured_at} />
                </dd>
              </div>
              <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2">
                <dt className="text-muted-foreground">Coverage</dt>
                <dd className="text-foreground">{source.coverage}</dd>
              </div>
              <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2 last:pb-0">
                <dt className="text-muted-foreground">Format</dt>
                <dd className="text-foreground">
                  {formatMediaTypeLabel(source.media_type)}
                  {detail?.lineCount !== null && detail?.lineCount !== undefined && ` · ${detail.lineCount} ${detail.lineCount === 1 ? "line" : "lines"}`}
                </dd>
              </div>
            </dl>

            {/* Collapsible verification info */}
            <Collapsible className="pt-1">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="inline-flex min-h-7 cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
                >
                  <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150" />
                  <span>Verification details</span>
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <dl className="mt-2 divide-y divide-hairline-subtle rounded-[8px] border border-hairline-subtle bg-inset px-3 py-1 text-xs">
                  <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2">
                    <dt className="text-muted-foreground">Snapshot ID</dt>
                    <dd className="break-all font-mono text-secondary-text">{detail?.displayId ? `${detail.displayId} (${source.id})` : source.id}</dd>
                  </div>
                  <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2">
                    <dt className="text-muted-foreground">Media type</dt>
                    <dd className="font-mono text-secondary-text">{source.media_type}</dd>
                  </div>
                  <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2">
                    <dt className="text-muted-foreground">Content hash</dt>
                    <dd className="break-all font-mono text-secondary-text">{source.content_hash}</dd>
                  </div>
                </dl>
              </CollapsibleContent>
            </Collapsible>
          </section>

          {/* Direct citations by Beliefs */}
          {detail && detail.citedBy.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold text-foreground">Cited directly by ({detail.citedBy.length})</h3>
              <div className="flex flex-col gap-0.5">
                {detail.citedBy.map(({ ref, belief }) => (
                  <button
                    key={`${beliefKey(belief.ref)}:${ref.locator ?? ""}`}
                    type="button"
                    onClick={() => pushInspect({ type: "belief", ref: belief.ref })}
                    className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-sm text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
                  >
                    <KindBadge kind={belief.kind} pill />
                    <span className="min-w-0 flex-1 truncate text-foreground">{belief.claim}</span>
                    {ref.locator && <span className="flex-none font-mono text-xs text-muted-foreground">{ref.locator}</span>}
                    <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Related findings */}
          {detail && detail.findings.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold text-foreground">Related findings ({detail.findings.length})</h3>
              <div className="flex flex-col gap-0.5">
                {detail.findings.map(finding => (
                  <button
                    key={finding.id}
                    type="button"
                    onClick={() => {
                      clearInspect()
                      void navigate({ to: "/findings", search: { ticket: finding.id } })
                    }}
                    className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-sm text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
                  >
                    <DeliveryBadge delivery={finding.delivery} iconOnly />
                    <span className="flex-none font-mono text-xs text-muted-foreground">{finding.displayId}</span>
                    <span className="min-w-0 flex-1 truncate text-foreground">{finding.question}</span>
                    <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
