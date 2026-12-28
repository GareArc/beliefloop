import { canUseWASM, type FileContents, type HighlighterTypes, type SelectedLineRange, type SupportedLanguages } from "@pierre/diffs"
import { File as PierreFile } from "@pierre/diffs/react"
import { useMemo } from "react"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

export const PIERRE_THEMES = { light: "pierre-light", dark: "pierre-dark" } as const

// Match BeliefLoop's purple accent for cited-line selection & workbench monospace rhythm.
export const WORKBENCH_DIFF_CSS = `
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

export function getPreferredHighlighter(): HighlighterTypes {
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
