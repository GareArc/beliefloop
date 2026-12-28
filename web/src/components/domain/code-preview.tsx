import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs"
import { FileDiff as PierreFileDiff } from "@pierre/diffs/react"
import { type ReactNode, useMemo, useState } from "react"
import { CodeFilePreview, getPreferredHighlighter, PIERRE_THEMES, WORKBENCH_DIFF_CSS } from "@/components/domain/code-file-preview"
import {
  citedRangeForFileLines,
  type FragmentLine,
  inferDisplayFileName,
  inferPreviewLanguage,
  isMarkdownMediaType,
  mapRawDiffCitedRanges,
} from "@/components/domain/code-preview-utils"
import { MarkdownPreview } from "@/components/domain/markdown-preview"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

export { CodeFilePreview, MarkdownPreview }

const SEGMENTED_GROUP_CLASS = "inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
const SEGMENTED_ITEM_CLASS =
  "cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"

function SourcePreviewToggle({ value, onChange }: { value: "source" | "preview"; onChange: (next: "source" | "preview") => void }) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={next => {
        if (next === "source" || next === "preview") onChange(next)
      }}
      aria-label="Document view mode"
      className={SEGMENTED_GROUP_CLASS}
    >
      <ToggleGroupItem value="source" className={SEGMENTED_ITEM_CLASS}>
        Source
      </ToggleGroupItem>
      <ToggleGroupItem value="preview" className={SEGMENTED_ITEM_CLASS}>
        Preview
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

export function DocumentTextViewer({
  name,
  contents,
  format,
  header,
  className,
}: {
  name: string
  contents: string
  format: "markdown" | "text"
  header?: ReactNode
  className?: string
}) {
  const [viewMode, setViewMode] = useState<"source" | "preview">("source")
  const isMarkdown = format === "markdown"

  return (
    <div className="space-y-2">
      {(header || isMarkdown) && (
        <div className={cn("flex flex-wrap items-center gap-2", header ? "justify-between" : "justify-start")}>
          {header && <div className="min-w-0 flex-1">{header}</div>}
          {isMarkdown && <SourcePreviewToggle value={viewMode} onChange={setViewMode} />}
        </div>
      )}

      {isMarkdown && viewMode === "preview" ? (
        <MarkdownPreview contents={contents} className={className} />
      ) : (
        <CodeFilePreview name={name} contents={contents} lang={isMarkdown ? "markdown" : "text"} className={className} />
      )}
    </div>
  )
}

function RawExcerptFallback({ lines, isDiff }: { lines: readonly FragmentLine[]; isDiff: boolean }) {
  return (
    <div className="overflow-x-auto rounded-[8px] border border-hairline-subtle bg-inset py-2.5 font-mono text-[0.8125rem]">
      {lines.map(line => {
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
  )
}

export function SourceCaptureViewer({
  lines,
  isComplete,
  mediaType,
  location,
}: {
  lines: readonly FragmentLine[]
  isComplete: boolean
  mediaType: string
  location: string | null | undefined
}) {
  const theme = useUiStore(state => state.theme)
  const preferredHighlighter = getPreferredHighlighter()
  const [diffViewMode, setDiffViewMode] = useState<"diff" | "raw">("diff")
  const [diffStyle, setDiffStyle] = useState<"unified" | "split">("unified")
  const [markdownViewMode, setMarkdownViewMode] = useState<"source" | "preview">("source")

  const isDiff = mediaType === "text/x-diff"
  const startsAtFirstLine = (lines[0]?.number ?? 1) === 1
  const rawText = useMemo(() => lines.map(line => line.text).join("\n"), [lines])

  // Parse unified diff only when the capture starts at line 1 and is complete (so headers & hunk offsets are intact).
  const parsedDiffFiles = useMemo<FileDiffMetadata[]>(() => {
    if (!isDiff || !isComplete || !startsAtFirstLine || !rawText.trim()) return []
    try {
      const patches = parsePatchFiles(rawText)
      return patches.flatMap(patch => patch.files).filter(file => file.hunks.length > 0)
    } catch {
      return []
    }
  }, [isComplete, isDiff, rawText, startsAtFirstLine])

  const canRenderPatchDiff = parsedDiffFiles.length > 0

  const diffSelectedRanges = useMemo(
    () => (canRenderPatchDiff ? mapRawDiffCitedRanges(lines, parsedDiffFiles.length) : []),
    [canRenderPatchDiff, lines, parsedDiffFiles.length],
  )

  const fileSelectedRange = useMemo(() => (startsAtFirstLine ? citedRangeForFileLines(lines) : null), [lines, startsAtFirstLine])

  const diffOptions = useMemo(
    () => ({
      theme: PIERRE_THEMES,
      themeType: theme,
      preferredHighlighter,
      diffStyle,
      overflow: "wrap" as const,
      unsafeCSS: WORKBENCH_DIFF_CSS,
    }),
    [diffStyle, preferredHighlighter, theme],
  )

  // Mid-file truncated fragment (starts at line > 1): keep exact physical line numbers rather than renumbering to 1.
  if (!startsAtFirstLine) {
    return <RawExcerptFallback lines={lines} isDiff={isDiff} />
  }

  // Complete unified diff: offer rendered @pierre/diffs Patch view alongside raw line-numbered capture view.
  if (canRenderPatchDiff) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            type="single"
            value={diffViewMode}
            onValueChange={next => {
              if (next === "diff" || next === "raw") setDiffViewMode(next)
            }}
            aria-label="Diff view mode"
            className={SEGMENTED_GROUP_CLASS}
          >
            <ToggleGroupItem value="diff" className={SEGMENTED_ITEM_CLASS}>
              Diff
            </ToggleGroupItem>
            <ToggleGroupItem value="raw" className={SEGMENTED_ITEM_CLASS}>
              Raw lines
            </ToggleGroupItem>
          </ToggleGroup>

          {diffViewMode === "diff" && (
            <ToggleGroup
              type="single"
              value={diffStyle}
              onValueChange={next => {
                if (next === "unified" || next === "split") setDiffStyle(next)
              }}
              aria-label="Diff layout style"
              className={SEGMENTED_GROUP_CLASS}
            >
              <ToggleGroupItem value="unified" className={SEGMENTED_ITEM_CLASS}>
                Unified
              </ToggleGroupItem>
              <ToggleGroupItem value="split" className={SEGMENTED_ITEM_CLASS}>
                Split
              </ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>

        {diffViewMode === "diff" ? (
          <div className="flex flex-col gap-3">
            {parsedDiffFiles.map((fileDiff, index) => (
              <div key={`${fileDiff.prevName ?? ""}:${fileDiff.name}`} className="overflow-hidden rounded-[8px] border border-hairline-subtle bg-inset">
                <PierreFileDiff fileDiff={fileDiff} selectedLines={diffSelectedRanges[index] ?? null} options={diffOptions} />
              </div>
            ))}
          </div>
        ) : (
          <CodeFilePreview name={inferDisplayFileName(location, mediaType)} contents={rawText} lang="diff" selectedLines={fileSelectedRange} />
        )}
      </div>
    )
  }

  // Non-diff source starting at line 1 (documents, config files, code files, transcripts):
  const displayName = inferDisplayFileName(location, mediaType)
  const isMarkdown = isMarkdownMediaType(mediaType, displayName)
  const lang = inferPreviewLanguage(mediaType, displayName)

  if (isMarkdown && isComplete) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SourcePreviewToggle value={markdownViewMode} onChange={setMarkdownViewMode} />
          {markdownViewMode === "preview" && fileSelectedRange && (
            <span className="text-[11px] text-muted-foreground">Cited lines highlighted in Source view</span>
          )}
        </div>

        {markdownViewMode === "preview" ? (
          <MarkdownPreview contents={rawText} />
        ) : (
          <CodeFilePreview name={displayName} contents={rawText} lang="markdown" selectedLines={fileSelectedRange} />
        )}
      </div>
    )
  }

  return <CodeFilePreview name={displayName} contents={rawText} lang={lang} selectedLines={fileSelectedRange} />
}
