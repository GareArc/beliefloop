import {
  canUseWASM,
  type FileContents,
  type FileDiffMetadata,
  type HighlighterTypes,
  parsePatchFiles,
  type SelectedLineRange,
  type SupportedLanguages,
} from "@pierre/diffs"
import { File as PierreFile, FileDiff as PierreFileDiff } from "@pierre/diffs/react"
import { useMemo, useState } from "react"
import {
  citedRangeForFileLines,
  type FragmentLine,
  inferDisplayFileName,
  inferPreviewLanguage,
  mapRawDiffCitedRanges,
} from "@/components/domain/code-preview-utils"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const PIERRE_THEMES = { light: "pierre-light", dark: "pierre-dark" } as const

// Match BeliefLoop's purple accent for cited-line selection & workbench monospace rhythm.
const WORKBENCH_DIFF_CSS = `
  :host {
    --diffs-font-size: 12.5px;
    --diffs-line-height: 1.6;
    --diffs-selection-color-number: #5c50bd;
    --diffs-bg-selection-light: rgba(96, 84, 203, 0.14);
    --diffs-bg-selection-number-light: rgba(96, 84, 203, 0.22);
    --diffs-bg-selection-dark: rgba(164, 150, 250, 0.2);
    --diffs-bg-selection-number-dark: rgba(164, 150, 250, 0.3);
  }
`

let cachedHighlighter: HighlighterTypes | null = null

function getPreferredHighlighter(): HighlighterTypes {
  if (cachedHighlighter !== null) return cachedHighlighter
  try {
    cachedHighlighter = canUseWASM() ? "highlights" : "shiki-js"
  } catch {
    cachedHighlighter = "shiki-js"
  }
  return cachedHighlighter
}

export function CodeFilePreview({
  name,
  contents,
  lang,
  selectedLines = null,
  showHeader = false,
  className,
}: {
  name: string
  contents: string
  lang?: SupportedLanguages
  selectedLines?: SelectedLineRange | null
  showHeader?: boolean
  className?: string
}) {
  const theme = useUiStore(state => state.theme)
  const preferredHighlighter = getPreferredHighlighter()

  const normalizedContents = useMemo(() => contents.replace(/\r?\n$/, ""), [contents])
  const file = useMemo<FileContents>(() => ({ name, contents: normalizedContents, ...(lang ? { lang } : {}) }), [lang, name, normalizedContents])
  const options = useMemo(
    () => ({
      theme: PIERRE_THEMES,
      themeType: theme,
      preferredHighlighter,
      disableFileHeader: !showHeader,
      overflow: "wrap" as const,
      unsafeCSS: WORKBENCH_DIFF_CSS,
    }),
    [preferredHighlighter, showHeader, theme],
  )

  return (
    <div className={cn("overflow-hidden rounded-[8px] border border-hairline-subtle bg-inset", className)}>
      <PierreFile file={file} selectedLines={selectedLines} options={options} />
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
  const [viewMode, setViewMode] = useState<"diff" | "raw">("diff")
  const [diffStyle, setDiffStyle] = useState<"unified" | "split">("unified")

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
            value={viewMode}
            onValueChange={next => {
              if (next === "diff" || next === "raw") setViewMode(next)
            }}
            aria-label="Diff view mode"
            className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
          >
            <ToggleGroupItem
              value="diff"
              className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
            >
              Diff
            </ToggleGroupItem>
            <ToggleGroupItem
              value="raw"
              className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
            >
              Raw lines
            </ToggleGroupItem>
          </ToggleGroup>

          {viewMode === "diff" && (
            <ToggleGroup
              type="single"
              value={diffStyle}
              onValueChange={next => {
                if (next === "unified" || next === "split") setDiffStyle(next)
              }}
              aria-label="Diff layout style"
              className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
            >
              <ToggleGroupItem
                value="unified"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                Unified
              </ToggleGroupItem>
              <ToggleGroupItem
                value="split"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                Split
              </ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>

        {viewMode === "diff" ? (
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
  const lang = inferPreviewLanguage(mediaType, displayName)
  return <CodeFilePreview name={displayName} contents={rawText} lang={lang} selectedLines={fileSelectedRange} />
}
