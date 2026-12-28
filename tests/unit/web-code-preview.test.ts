import { describe, expect, test } from "bun:test"
import {
  citedRangeForFileLines,
  extractFenceLanguage,
  type FragmentLine,
  inferDisplayFileName,
  inferPreviewLanguage,
  isMarkdownMediaType,
  mapRawDiffCitedRanges,
} from "../../web/src/components/domain/code-preview-utils"

const SAMPLE_DIFF = [
  "diff --git a/gateway/limits.conf b/gateway/limits.conf",
  "--- a/gateway/limits.conf",
  "+++ b/gateway/limits.conf",
  "@@ -1,4 +1,6 @@",
  " server {",
  "   listen 443 ssl;",
  "+",
  "+  # Refuse larger bodies before they reach the application.",
  "+  client_max_body_size 20m;",
  "   proxy_pass http://uploads;",
  " }",
]

const toLines = (raw: string[], cited: number[]): FragmentLine[] =>
  raw.map((text, idx) => ({ number: idx + 1, text, isCited: cited.includes(idx + 1) }))

describe("code-preview-utils", () => {
  test("maps raw diff physical cited lines to target file line numbers", () => {
    const lines = toLines(SAMPLE_DIFF, [8, 9])
    const ranges = mapRawDiffCitedRanges(lines, 1)
    expect(ranges).toEqual([{ start: 4, end: 5, side: "additions", endSide: "additions" }])
  })

  test("maps deletions and multi-file diffs independently", () => {
    const multi = [
      ...SAMPLE_DIFF,
      "diff --git a/docs/limits.md b/docs/limits.md",
      "--- a/docs/limits.md",
      "+++ b/docs/limits.md",
      "@@ -10,3 +10,2 @@",
      " # Limits",
      "-Old limit: 10 MB",
      " New limit: 50 MB",
    ]
    const lines = toLines(multi, [17])
    const ranges = mapRawDiffCitedRanges(lines, 2)
    expect(ranges).toEqual([null, { start: 11, end: 11, side: "deletions", endSide: "deletions" }])
  })

  test("computes contiguous cited range for 1-based file lines", () => {
    const lines = toLines(["line 1", "line 2", "line 3", "line 4"], [2, 3])
    expect(citedRangeForFileLines(lines)).toEqual({ start: 2, end: 3 })
    expect(citedRangeForFileLines(toLines(["a", "b"], []))).toBeNull()
  })

  test("infers display file names and languages from source metadata", () => {
    expect(inferDisplayFileName("document:upload-rules.md", "text/markdown")).toBe("upload-rules.md")
    expect(inferDisplayFileName("human:resolution-ticket-1", "text/plain")).toBe("resolution-transcript.txt")
    expect(inferDisplayFileName("https://github.com/acme/gateway/blob/main/mobile.conf", "text/plain")).toBe("mobile.conf")
    expect(inferPreviewLanguage("text/x-diff", "changes.diff")).toBe("diff")
    expect(inferPreviewLanguage("text/markdown", "upload-rules.md")).toBe("markdown")
    expect(inferPreviewLanguage("text/plain", "mobile.conf")).toBe("nginx")
    expect(inferPreviewLanguage("text/plain", "notes.txt")).toBe("text")
  })

  test("detects Markdown sources and extracts fenced code block languages", () => {
    expect(isMarkdownMediaType("text/markdown", "notes.txt")).toBe(true)
    expect(isMarkdownMediaType("text/plain", "guide.md")).toBe(true)
    expect(isMarkdownMediaType("text/plain", "policy.MARKDOWN?v=1")).toBe(true)
    expect(isMarkdownMediaType("text/plain", "notes.txt")).toBe(false)
    expect(extractFenceLanguage("language-typescript")).toBe("typescript")
    expect(extractFenceLanguage("hljs lang-nginx")).toBe("nginx")
    expect(extractFenceLanguage(undefined)).toBeUndefined()
  })
})
