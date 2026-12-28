import { type BeliefRef, beliefKey, type SourceRef } from "@beliefloop/contracts"
import { displayId, EvidenceStageView, type EvidenceUseView, type JudgmentDetail, type ModelUsageView } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { AlertTriangle, ChevronRight, CircleCheck, Info, Loader2 } from "lucide-react"
import { useApiQuery } from "@/api/hooks"
import { ActorLabel } from "@/components/domain/actor-label"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ClassificationBadge, DeliveryBadge, KindBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { SourceLinkChip } from "@/features/findings/evidence-tree"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

// Never hide unknown calls behind a single total number.
function formatTokens(tokens: ModelUsageView["inputTokens"]): string {
  const known = tokens.known.toLocaleString("en-US")
  if (tokens.unknownCalls > 0) {
    return `${known} + unknown (${tokens.unknownCalls})`
  }
  return known
}

function EvidenceRecordRow({
  item,
  beliefByKey,
  sourceLocationById,
}: {
  item: EvidenceUseView
  beliefByKey: Map<string, JudgmentDetail["beliefs"][number]["belief"]>
  sourceLocationById: Map<string, string | null>
}) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const unknownSeed = item.seeds === "unknown"

  if ("belief" in item.record) {
    const ref = item.record.belief
    const summary = beliefByKey.get(beliefKey(ref))
    const label = summary ? summary.displayId : displayId("B", ref.belief_id)
    return (
      <div className="flex flex-col gap-1 border-b border-hairline-subtle py-2.5 last:border-b-0">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => pushInspect({ type: "belief", ref })}
            className="cursor-pointer font-mono text-xs font-semibold text-purple underline-offset-2 hover:underline"
          >
            {label}
          </button>
          {summary && <KindBadge kind={summary.kind} pill />}
          {summary?.state === "retired" && <span className="text-[11px] font-medium text-muted-foreground">· Retired</span>}
          {unknownSeed && <span className="text-[11px] text-muted-foreground">· Trigger item not recorded</span>}
        </div>
        <p className="text-[0.8125rem] leading-snug text-foreground">{summary?.claim ?? "Record unavailable."}</p>
      </div>
    )
  }

  const sref = item.record.source
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-subtle py-2 last:border-b-0">
      <SourceLinkChip sourceRef={sref} location={sourceLocationById.get(sref.source_id)} />
      {unknownSeed && <span className="text-[11px] text-muted-foreground">Trigger item not recorded</span>}
    </div>
  )
}

export function AnalysisInspectView({ operationId }: { operationId: string }) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const clearInspect = useUiStore(state => state.clearInspect)

  const query = useApiQuery("getJudgment", { params: { operationId } })
  const data = query.data

  if (query.isLoading && !data) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>Loading analysis…</span>
      </div>
    )
  }

  if (query.error && !data) {
    return <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />
  }

  if (!data) return null

  const { summary, causes, results, runs, recordedBy, beliefs, sources } = data

  const beliefByKey = new Map<string, JudgmentDetail["beliefs"][number]["belief"]>()
  for (const item of beliefs) {
    beliefByKey.set(beliefKey(item.ref), item.belief)
  }
  const sourceLocationById = new Map<string, string | null>()
  for (const item of sources) {
    sourceLocationById.set(item.ref.source_id, item.source?.origin.location ?? null)
  }

  // Deduplicate evidence uses per stage across runs (without fabricating reasons).
  const byStage: Record<EvidenceStageView, EvidenceUseView[]> = {
    [EvidenceStageView.Adopted]: [],
    [EvidenceStageView.Opened]: [],
    [EvidenceStageView.Hit]: [],
  }
  const seenStageKeys = new Set<string>()
  for (const run of runs) {
    for (const ev of run.evidence) {
      const recKey = "belief" in ev.record ? `b:${beliefKey(ev.record.belief)}` : `s:${ev.record.source.source_id}:${ev.record.source.locator ?? ""}`
      const dedupKey = `${ev.stage}:${recKey}`
      if (seenStageKeys.has(dedupKey)) continue
      seenStageKeys.add(dedupKey)
      byStage[ev.stage].push(ev)
    }
  }

  // Collect run failures and projection/search limitations.
  const runFailures = runs.filter(r => r.failure !== null)
  const searchLimitations = runs.flatMap(run =>
    run.searches.flatMap(search =>
      search.contributions
        .filter(c => c.status !== "ready" || c.limitations.length > 0)
        .map(c => ({ runId: run.runId, operation: search.operation, projection: c.projection, status: c.status, limitations: c.limitations })),
    ),
  )

  const allUsage = runs.flatMap(run => run.usage)

  const openTicket = (ticketId: string) => {
    clearInspect()
    void navigate({ to: "/findings/$ticketId", params: { ticketId } })
  }

  const openBelief = (ref: BeliefRef) => pushInspect({ type: "belief", ref })
  const openSource = (ref: SourceRef) => pushInspect({ type: "source", ref })

  return (
    <div className="flex flex-col gap-5 text-secondary-text">
      {/* 1. Business summary */}
      <section className="flex flex-col gap-3 border-b border-hairline pb-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono font-semibold text-purple">{summary.displayId}</span>
          {summary.aligned > 0 && (
            <span className="inline-flex items-center gap-1 font-semibold text-green">
              <CircleCheck aria-hidden="true" className="size-3.5" />
              {summary.aligned} aligned
            </span>
          )}
          {summary.unresolved > 0 && (
            <span className="inline-flex items-center gap-1 rounded-[5px] border border-[color-mix(in_srgb,var(--warning)_35%,transparent)] px-1.5 py-0.5 font-semibold text-warning">
              {summary.unresolved} unresolved
            </span>
          )}
          <RelativeTime value={summary.recordedAt} className="ml-auto text-xs text-muted-foreground" />
        </div>

        <h2 className="text-base font-semibold leading-snug text-foreground">{summary.headline ?? summary.operationId}</h2>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-[0.8125rem]">
          <dt className="text-muted-foreground">Performed by</dt>
          <dd>
            <ActorLabel actor={summary.actor} size="xs" />
          </dd>
          <dt className="text-muted-foreground">Summary</dt>
          <dd className="tabular-nums text-foreground">
            {summary.seeds} {summary.seeds === 1 ? "item" : "items"} checked · {summary.inferences} {summary.inferences === 1 ? "inference" : "inferences"} ·{" "}
            {summary.ticketIds.length} {summary.ticketIds.length === 1 ? "finding" : "findings"}
          </dd>
        </dl>
      </section>

      {/* 2. Per-item results */}
      <section className="flex flex-col gap-2.5 border-b border-hairline pb-4">
        <h3 className="text-sm font-semibold text-foreground">Checked items ({results.length})</h3>
        <div className="flex flex-col gap-2.5">
          {results.map(res => {
            const seedKey = beliefKey(res.seed)
            const seedLabel = res.belief ? res.belief.displayId : displayId("B", res.seed.belief_id)
            return (
              <div key={seedKey} className="flex flex-col gap-2 rounded-[8px] border border-hairline bg-card p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => openBelief(res.seed)}
                    className="cursor-pointer font-mono font-semibold text-purple underline-offset-2 hover:underline"
                  >
                    {seedLabel}
                  </button>
                  <span
                    className={cn(
                      "font-semibold",
                      res.status === "unresolved" ? "text-warning" : res.assessment === "aligned" ? "text-green" : "text-secondary-text",
                    )}
                  >
                    {res.status === "unresolved" ? "Unresolved" : res.assessment === "aligned" ? "Aligned" : "Covered"}
                  </span>
                </div>

                {res.belief && <p className="text-[0.8125rem] leading-snug text-foreground">{res.belief.claim}</p>}
                {res.reason && <p className="text-xs leading-relaxed text-muted-foreground">{res.reason}</p>}

                {res.outputs.length > 0 ? (
                  <div className="flex flex-col gap-1.5 border-t border-hairline-subtle pt-2">
                    {res.outputs.map(out =>
                      out.type === "review" ? (
                        <div key={out.ticketId} className="flex flex-col gap-1 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <ClassificationBadge classification={out.classification} />
                            <DeliveryBadge delivery={out.delivery} />
                            <button
                              type="button"
                              onClick={() => openTicket(out.ticketId)}
                              className="ml-auto cursor-pointer font-medium text-purple underline-offset-2 hover:underline"
                            >
                              Open finding →
                            </button>
                          </div>
                          <p className="text-foreground">{out.question}</p>
                        </div>
                      ) : (
                        <div key={out.belief ? beliefKey(out.belief.ref) : out.claim} className="flex flex-col gap-1 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <KindBadge kind="inferred" pill />
                            {out.belief && (
                              <button
                                type="button"
                                onClick={() => openBelief(out.belief!.ref)}
                                className="cursor-pointer font-mono font-semibold text-purple underline-offset-2 hover:underline"
                              >
                                {out.belief.displayId}
                              </button>
                            )}
                          </div>
                          <p className="text-foreground">{out.claim}</p>
                        </div>
                      ),
                    )}
                  </div>
                ) : (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Info aria-hidden="true" className="size-3.5 flex-none" />
                    <span>
                      {res.assessment === "aligned" ? "Recorded as aligned with an active asserted rule." : "No finding or inference recorded for this item."}
                    </span>
                  </p>
                )}

                {(res.premises.length > 0 || res.sources.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-hairline-subtle pt-1.5 text-xs">
                    {res.premises.map(p => (
                      <button
                        key={beliefKey(p)}
                        type="button"
                        onClick={() => openBelief(p)}
                        className="cursor-pointer font-mono text-purple underline-offset-2 hover:underline"
                      >
                        {displayId("B", p.belief_id)}
                      </button>
                    ))}
                    {res.sources.map(s => (
                      <button
                        key={`${s.source_id}:${s.locator ?? ""}`}
                        type="button"
                        onClick={() => openSource(s)}
                        className="cursor-pointer font-mono text-secondary-text underline-offset-2 hover:text-purple hover:underline"
                      >
                        {displayId("S", s.source_id)}
                        {s.locator ? ` · ${s.locator}` : ""}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* 3. Evidence by stage (strictly adopted / opened / hit — no invented per-hit reasons) */}
      <section className="flex flex-col gap-3 border-b border-hairline pb-4">
        <h3 className="text-sm font-semibold text-foreground">Recorded evidence by stage</h3>

        <div className="space-y-3">
          <div>
            <h4 className="mb-1 text-xs font-semibold text-foreground">Adopted ({byStage.adopted.length})</h4>
            {byStage.adopted.length > 0 ? (
              byStage.adopted.map(ev => (
                <EvidenceRecordRow
                  key={`adopted-${"belief" in ev.record ? beliefKey(ev.record.belief) : `${ev.record.source.source_id}:${ev.record.source.locator ?? ""}`}`}
                  item={ev}
                  beliefByKey={beliefByKey}
                  sourceLocationById={sourceLocationById}
                />
              ))
            ) : (
              <p className="text-xs text-muted-foreground">None recorded.</p>
            )}
          </div>

          {byStage.opened.length > 0 && (
            <div className="border-t border-hairline-subtle pt-2.5">
              <h4 className="mb-1 text-xs font-semibold text-muted-foreground">Opened, not adopted ({byStage.opened.length})</h4>
              {byStage.opened.map(ev => (
                <EvidenceRecordRow
                  key={`opened-${"belief" in ev.record ? beliefKey(ev.record.belief) : `${ev.record.source.source_id}:${ev.record.source.locator ?? ""}`}`}
                  item={ev}
                  beliefByKey={beliefByKey}
                  sourceLocationById={sourceLocationById}
                />
              ))}
            </div>
          )}

          {byStage.hit.length > 0 && (
            <div className="border-t border-hairline-subtle pt-2.5">
              <h4 className="mb-1 text-xs font-semibold text-muted-foreground">Unopened search hits ({byStage.hit.length})</h4>
              {byStage.hit.map(ev => (
                <EvidenceRecordRow
                  key={`hit-${"belief" in ev.record ? beliefKey(ev.record.belief) : `${ev.record.source.source_id}:${ev.record.source.locator ?? ""}`}`}
                  item={ev}
                  beliefByKey={beliefByKey}
                  sourceLocationById={sourceLocationById}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 4. Failures & search limitations */}
      {(runFailures.length > 0 || searchLimitations.length > 0) && (
        <section className="flex flex-col gap-2 border-b border-hairline pb-4">
          <h3 className="text-sm font-semibold text-foreground">Limitations & failures</h3>
          {runFailures.map(run => (
            <div
              key={run.runId}
              className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--red-bg)_45%,var(--background))] p-3 text-xs text-destructive"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
              <span>
                <strong className="font-mono">{run.runId}</strong>: {run.failure?.message}
              </span>
            </div>
          ))}
          {searchLimitations.map(lim => (
            <div
              key={`${lim.runId}:${lim.operation}:${lim.projection}:${lim.status}`}
              className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--orange)_28%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_40%,var(--background))] p-3 text-xs text-warning"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
              <span>
                <strong>{lim.projection}</strong> ({lim.status}){lim.limitations.length > 0 ? `: ${lim.limitations.join("; ")}` : ""}
              </span>
            </div>
          ))}
        </section>
      )}

      {/* 5. Collapsible Technical Details (runs, projections, searches, model usage with known + unknownCalls) */}
      <Collapsible className="rounded-[8px] border border-hairline-subtle bg-inset">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-[8px] px-3 py-2 text-left text-xs font-semibold text-secondary-text transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
          >
            <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground transition-transform duration-150" />
            <span>Technical details</span>
            <span className="ml-auto font-normal text-muted-foreground">
              {runs.length} {runs.length === 1 ? "run" : "runs"} · {allUsage.length} {allUsage.length === 1 ? "usage entry" : "usage entries"}
            </span>
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent className="flex flex-col gap-4 border-t border-hairline-subtle px-3 pt-3 pb-4 text-xs">
          {causes.length > 0 && (
            <div className="space-y-1 border-b border-hairline-subtle pb-3">
              <p className="font-medium text-muted-foreground">Trigger operations</p>
              <p className="break-all font-mono text-secondary-text">{causes.join(", ")}</p>
            </div>
          )}

          {/* Runs & projections */}
          {runs.map(run => (
            <div key={run.runId} className="space-y-2 border-b border-hairline-subtle pb-3 last:border-b-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-foreground">{run.runId}</span>
                <span className="text-muted-foreground">{run.status ?? "end not recorded"}</span>
                {run.runId === recordedBy && (
                  <span className="rounded-[4px] bg-selected px-1.5 py-0.5 text-[11px] font-medium text-purple">Recorded decision</span>
                )}
              </div>

              {run.projections.length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Index checkpoints</p>
                  <div className="divide-y divide-hairline-subtle rounded-[6px] border border-hairline-subtle bg-card px-2.5">
                    {run.projections.map(proj => (
                      <div key={proj.projection} className="flex items-center justify-between gap-2 py-1.5">
                        <span className="text-foreground">{proj.projection}</span>
                        <span className="font-mono text-muted-foreground">checkpoint {proj.checkpoint}</span>
                        <span
                          className={cn(
                            "font-medium",
                            proj.status === "ready" ? "text-green" : proj.status === "not_ready" ? "text-destructive" : "text-warning",
                          )}
                        >
                          {proj.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {run.searches.length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Searches ({run.searches.length})</p>
                  <ul className="space-y-1">
                    {run.searches.map(search => (
                      <li
                        key={`${search.operation}:${search.query ?? ""}:${search.hits.length}`}
                        className="rounded-[6px] bg-card px-2.5 py-1.5 text-secondary-text"
                      >
                        <span className="font-mono text-foreground">{search.operation}</span>
                        {search.query && <span> “{search.query}”</span>}
                        <span className="text-muted-foreground"> · {search.hits.length} hit(s)</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {run.usage.length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Model usage</p>
                  <div className="overflow-x-auto rounded-[6px] border border-hairline-subtle bg-card">
                    <table className="w-full min-w-[520px] border-collapse text-left text-[11px]">
                      <thead>
                        <tr className="border-b border-hairline bg-sidebar text-muted-foreground">
                          <th className="whitespace-nowrap px-2.5 py-1.5 font-medium">Model / Purpose</th>
                          <th className="whitespace-nowrap px-2.5 py-1.5 font-medium">Calls</th>
                          <th className="whitespace-nowrap px-2.5 py-1.5 font-medium">Input</th>
                          <th className="whitespace-nowrap px-2.5 py-1.5 font-medium">Cached</th>
                          <th className="whitespace-nowrap px-2.5 py-1.5 font-medium">Output</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline-subtle font-mono">
                        {run.usage.map(row => (
                          <tr key={`${row.model}:${row.purpose ?? "unknown"}`}>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-foreground">
                              <div>{row.model}</div>
                              <div className="font-sans text-[10px] text-muted-foreground">{row.purpose ?? "unknown"}</div>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-secondary-text">
                              {row.calls}
                              {row.failed > 0 && <span className="text-destructive"> ({row.failed} err)</span>}
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-secondary-text">{formatTokens(row.inputTokens)}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-secondary-text">{formatTokens(row.cachedInputTokens)}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-secondary-text">{formatTokens(row.outputTokens)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
