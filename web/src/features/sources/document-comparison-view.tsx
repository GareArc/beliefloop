import { type DocumentView, LineChange } from "@beliefloop/contracts/http"
import { ArrowLeftRight, CheckCircle2, Info, Loader2 } from "lucide-react"
import { useState } from "react"
import { useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { defaultComparePair } from "@/features/sources/documents-utils"
import { formatBytes } from "@/features/sources/intake-helpers"
import { cn } from "@/lib/utils"

export function DocumentComparisonView({ doc }: { doc: DocumentView }) {
  const initial = defaultComparePair(doc) ?? { from: doc.versions[0]!.version, to: doc.versions[0]!.version }
  const [fromVersion, setFromVersion] = useState(initial.from)
  const [toVersion, setToVersion] = useState(initial.to)

  const query = useApiQuery("compareDocumentVersions", {
    params: { document: doc.name },
    query: { from: fromVersion, to: toVersion, context: 3 },
  })

  const data = query.data
  const versionOptions = doc.versions

  const handleSwap = () => {
    setFromVersion(toVersion)
    setToVersion(fromVersion)
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Version pair picker */}
      <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-hairline-subtle bg-inset px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">From</span>
          <Select value={String(fromVersion)} onValueChange={next => setFromVersion(Number(next))}>
            <SelectTrigger aria-label="Base version" className="h-7 min-w-[92px] bg-card px-2 text-xs font-mono">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versionOptions.map((ver, index) => (
                <SelectItem key={ver.version} value={String(ver.version)}>
                  v{ver.version}
                  {index === 0 ? " (latest)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={handleSwap}
          aria-label="Swap compared versions"
          className="mx-1 h-7 px-1.5 text-muted-foreground"
        >
          <ArrowLeftRight aria-hidden="true" className="size-3.5" />
        </Button>

        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">To</span>
          <Select value={String(toVersion)} onValueChange={next => setToVersion(Number(next))}>
            <SelectTrigger aria-label="Target version" className="h-7 min-w-[92px] bg-card px-2 text-xs font-mono">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versionOptions.map((ver, index) => (
                <SelectItem key={ver.version} value={String(ver.version)}>
                  v{ver.version}
                  {index === 0 ? " (latest)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {data && (
          <div className="ml-auto flex items-center gap-2 text-xs font-mono tabular-nums">
            {data.isIdentical ? (
              <span className="font-sans text-muted-foreground">Identical</span>
            ) : (
              <>
                <span className="font-semibold text-green">+{data.added}</span>
                <span className="font-semibold text-destructive">-{data.removed}</span>
              </>
            )}
          </div>
        )}
      </div>

      {query.error && <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading && !data ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>
            Comparing v{fromVersion} and v{toVersion}...
          </span>
        </div>
      ) : data ? (
        <>
          {/* Compact version metadata summary */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span>
              v{data.from.version}: {data.from.lines} {data.from.lines === 1 ? "line" : "lines"} ({formatBytes(data.from.bytes)})
            </span>
            <span aria-hidden="true" className="opacity-55">
              →
            </span>
            <span>
              v{data.to.version}: {data.to.lines} {data.to.lines === 1 ? "line" : "lines"} ({formatBytes(data.to.bytes)})
            </span>
          </div>

          {!data.isComplete && (
            <div className="flex items-start gap-2 rounded-[8px] border border-hairline bg-inset px-3 py-2 text-xs text-secondary-text">
              <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-purple" />
              <span>Showing the first changes only; later hunks were truncated. Both full versions remain available in the Version tab.</span>
            </div>
          )}

          {data.isIdentical ? (
            <div className="flex items-center gap-2.5 rounded-[8px] border border-hairline-subtle bg-inset px-4 py-6 text-sm text-secondary-text">
              <CheckCircle2 aria-hidden="true" className="size-4 flex-none text-green" />
              <span>
                v{data.from.version} and v{data.to.version} have identical bytes.
              </span>
            </div>
          ) : data.hunks.length === 0 && data.from.endsWithLineFeed !== data.to.endsWithLineFeed ? (
            <div className="flex items-center gap-2.5 rounded-[8px] border border-hairline-subtle bg-inset px-4 py-4 text-xs text-secondary-text">
              <Info aria-hidden="true" className="size-4 flex-none text-purple" />
              <span>All lines are identical; the two versions differ only in a trailing newline.</span>
            </div>
          ) : (
            <div className="bl-scroll max-h-[460px] overflow-auto rounded-[8px] border border-hairline-subtle bg-inset font-mono text-[12.5px] leading-relaxed">
              {data.hunks.map((hunk, hunkIdx) => {
                const firstLine = hunk.lines[0]
                const hunkKey = `${firstLine?.change ?? "empty"}:${firstLine?.from ?? "n"}:${firstLine?.to ?? "n"}:${hunk.lines.length}`
                return (
                  <div key={hunkKey} className={cn(hunkIdx > 0 && "border-t border-hairline")}>
                    {hunkIdx > 0 && <div className="bg-card/60 px-3 py-1 text-[11px] text-muted-foreground select-none">···</div>}
                    <div className="py-1.5">
                      {hunk.lines.map(line => {
                        const isAdded = line.change === LineChange.Added
                        const isRemoved = line.change === LineChange.Removed
                        return (
                          <div
                            key={`${line.change}:${line.from ?? "n"}:${line.to ?? "n"}`}
                            className={cn(
                              "grid grid-cols-[36px_36px_18px_minmax(0,1fr)] items-baseline gap-1 px-2.5 py-0.5",
                              isAdded && "bg-[color-mix(in_srgb,var(--green)_13%,transparent)] text-foreground",
                              isRemoved && "bg-[color-mix(in_srgb,var(--destructive)_13%,transparent)] text-foreground",
                              !isAdded && !isRemoved && "text-secondary-text",
                            )}
                          >
                            <span className="select-none text-right text-[11px] text-muted-foreground tabular-nums">{line.from ?? ""}</span>
                            <span className="select-none text-right text-[11px] text-muted-foreground tabular-nums">{line.to ?? ""}</span>
                            <span
                              aria-hidden="true"
                              className={cn(
                                "select-none text-center font-semibold",
                                isAdded ? "text-green" : isRemoved ? "text-destructive" : "text-muted-foreground/50",
                              )}
                            >
                              {isAdded ? "+" : isRemoved ? "-" : " "}
                            </span>
                            <code className="whitespace-pre-wrap break-words">{line.text || " "}</code>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}
