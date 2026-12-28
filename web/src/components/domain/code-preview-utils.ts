import type { SelectedLineRange, SupportedLanguages } from "@pierre/diffs"

export type FragmentLine = {
  number: number
  text: string
  isCited: boolean
}

export function isMarkdownMediaType(mediaType: string, name?: string): boolean {
  if (mediaType === "text/markdown") return true
  if (!name) return false
  const clean = name.split(/[?#]/, 1)[0] ?? name
  return /\.(md|markdown)$/i.test(clean)
}

const FENCE_LANG_RE = /\blang(?:uage)?-([a-z0-9_+-]+)\b/i

export function extractFenceLanguage(className: string | undefined): SupportedLanguages | undefined {
  if (!className) return undefined
  const match = FENCE_LANG_RE.exec(className)
  if (!match?.[1]) return undefined
  return match[1].toLowerCase() as SupportedLanguages
}

export function inferPreviewLanguage(mediaType: string, name?: string): SupportedLanguages | undefined {
  if (mediaType === "text/x-diff") return "diff"
  if (isMarkdownMediaType(mediaType, name)) return "markdown"
  if (name) {
    const clean = name.split(/[?#]/, 1)[0] ?? name
    if (/\.conf$/i.test(clean)) return "nginx"
    if (/\.(ts|tsx|js|jsx|json|yaml|yml|py|go|rs|sh|bash|sql|html|css|toml|xml)$/i.test(clean)) {
      // Let @pierre/diffs infer from the filename extension.
      return undefined
    }
  }
  if (mediaType === "text/plain") return "text"
  return undefined
}

export function inferDisplayFileName(location: string | null | undefined, mediaType: string, fallback = "source.txt"): string {
  if (!location) return mediaType === "text/markdown" ? "document.md" : fallback
  if (location.startsWith("document:")) return location.slice("document:".length) || "document.md"
  if (location.startsWith("human:")) return "resolution-transcript.txt"
  const withoutQuery = location.split(/[?#]/, 1)[0] ?? location
  const last = withoutQuery.split("/").findLast(Boolean)
  if (last && last.includes(".")) return last
  if (mediaType === "text/markdown") return `${last ?? "document"}.md`
  if (mediaType === "text/x-diff") return `${last ?? "changes"}.diff`
  return last ? `${last}.txt` : fallback
}

// Compute a single contiguous SelectedLineRange for 1-based File views from `isCited` lines.
export function citedRangeForFileLines(lines: readonly FragmentLine[]): SelectedLineRange | null {
  let start: number | null = null
  let end: number | null = null
  for (const line of lines) {
    if (!line.isCited) continue
    if (start === null) start = line.number
    end = line.number
  }
  if (start === null || end === null) return null
  return { start, end }
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

// Map physical `isCited` line numbers from a raw unified diff capture to per-file SelectedLineRange
// targets in the parsed patch files (where line numbers represent target file lines, not raw patch lines).
export function mapRawDiffCitedRanges(lines: readonly FragmentLine[], fileCount: number): Array<SelectedLineRange | null> {
  const ranges: Array<SelectedLineRange | null> = Array.from({ length: fileCount }, () => null)
  let fileIndex = -1
  let inHunk = false
  let oldLine = 0
  let newLine = 0

  const recordHit = (idx: number, lineNumber: number, side: "additions" | "deletions") => {
    if (idx < 0 || idx >= fileCount) return
    const existing = ranges[idx]
    if (!existing) {
      ranges[idx] = { start: lineNumber, end: lineNumber, side, endSide: side }
    } else {
      ranges[idx] = { ...existing, end: lineNumber, endSide: side }
    }
  }

  for (const line of lines) {
    const text = line.text
    if (text.startsWith("diff --git ")) {
      fileIndex += 1
      inHunk = false
      continue
    }
    const hunkMatch = HUNK_HEADER_RE.exec(text)
    if (hunkMatch) {
      if (fileIndex < 0) fileIndex = 0
      oldLine = Number(hunkMatch[1])
      newLine = Number(hunkMatch[2])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (text.startsWith("\\ No newline at end of file")) continue

    if (text.startsWith("+")) {
      if (line.isCited) recordHit(fileIndex, newLine, "additions")
      newLine += 1
    } else if (text.startsWith("-")) {
      if (line.isCited) recordHit(fileIndex, oldLine, "deletions")
      oldLine += 1
    } else {
      // Context line (starts with space or empty line inside hunk)
      if (line.isCited) recordHit(fileIndex, newLine, "additions")
      oldLine += 1
      newLine += 1
    }
  }

  return ranges
}
