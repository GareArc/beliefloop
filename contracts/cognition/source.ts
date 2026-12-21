import { z } from "zod"
import { ContentHash, Id, isExactText, Text, Timestamp } from "../primitives"

const LINE_RANGE = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/

export function parseLocator(locator: string): { start: number; end: number } | null {
  const match = LINE_RANGE.exec(locator)
  if (!match) return null
  const start = Number(match[1])
  const end = match[2] === undefined ? start : Number(match[2])
  return start <= end ? { start, end } : null
}

// 1-based inclusive lines of a `text/*` capture, `L12` or `L12-L18`. Lines end at `\n`. Omit it to cite the whole capture.
export const SourceLocator = z
  .string()
  .regex(LINE_RANGE, "must be L<line> or L<start>-L<end>")
  .refine(locator => parseLocator(locator) !== null, "must not end before it starts")

export const SourceRef = z.strictObject({ source_id: Id, locator: SourceLocator.optional() })
export type SourceRef = z.infer<typeof SourceRef>

// Whether a complete read of `read` establishes everything that `cited` names. Whole-source reads support whole-source
// citations only. A line citation requires a successful range read to establish that the cited lines exist.
export function covers(read: SourceRef, cited: SourceRef): boolean {
  if (read.source_id !== cited.source_id) return false
  if (cited.locator === undefined) return read.locator === undefined
  if (read.locator === undefined) return false
  const shown = parseLocator(read.locator)
  const named = parseLocator(cited.locator)
  return shown !== null && named !== null && shown.start <= named.start && named.end <= shown.end
}

// The ID names this capture, not the upstream URL or its bytes. A changed upstream gets a new ID.
export const Source = z.strictObject({
  id: Id,
  media_type: z
    .string()
    .regex(/^[\w.+-]+\/[\w.+-]+(;.+)?$/, "must be a media type")
    .refine(isExactText, "must not contain NUL or an unpaired surrogate"),
  content_hash: ContentHash,
  captured_at: Timestamp,
  origin: z.strictObject({ location: Text, version: Text.optional() }),
  coverage: Text,
})
export type Source = z.infer<typeof Source>

export const PreparedSource = z.strictObject({ source: Source, bytes: z.instanceof(Uint8Array) })
export type PreparedSource = z.infer<typeof PreparedSource>
