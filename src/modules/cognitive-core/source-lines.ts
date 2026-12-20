import { parseLocator, type PreparedSource, type SourceRef } from "../../../contracts"

const TEXT = "text/"
const LINE_FEED = 10

// The bytes that `ref` names, or null if the capture has no such lines. Only a line feed ends a line, so a carriage
// return stays in it. Nothing after the last line feed is not a line, and therefore an empty capture has none.
export function locate({ source, bytes }: PreparedSource, { locator }: SourceRef): Uint8Array | null {
  if (locator === undefined) return bytes
  const range = parseLocator(locator)
  if (!range || !source.media_type.startsWith(TEXT)) return null
  const start = skipLines(bytes, 0, range.start - 1)
  if (start === null || start === bytes.length) return null
  const lastLine = skipLines(bytes, start, range.end - range.start)
  if (lastLine === null || lastLine === bytes.length) return null
  const end = bytes.indexOf(LINE_FEED, lastLine)
  return bytes.subarray(start, end === -1 ? bytes.length : end)
}

// Where the line starts that comes `count` lines after the one at `offset`.
function skipLines(bytes: Uint8Array, offset: number, count: number): number | null {
  let position = offset
  for (let skipped = 0; skipped < count; skipped++) {
    const end = bytes.indexOf(LINE_FEED, position)
    if (end === -1) return null
    position = end + 1
  }
  return position
}
