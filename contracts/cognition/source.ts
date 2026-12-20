import { z } from "zod"
import { AccessLabels } from "../authorization"
import { ContentHash, Id, Text, Timestamp } from "../primitives"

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

// The ID names this capture, not the upstream URL or its bytes. A changed upstream gets a new ID.
// A human reply about a Belief carries that Belief's labels.
export const Source = z.strictObject({
  id: Id,
  media_type: z.string().regex(/^[\w.+-]+\/[\w.+-]+(;.+)?$/, "must be a media type"),
  content_hash: ContentHash,
  captured_at: Timestamp,
  origin: z.strictObject({ location: Text, version: Text.optional() }),
  coverage: Text,
  access_labels: AccessLabels,
})
export type Source = z.infer<typeof Source>

export const PreparedSource = z.strictObject({ source: Source, bytes: z.instanceof(Uint8Array) })
export type PreparedSource = z.infer<typeof PreparedSource>
