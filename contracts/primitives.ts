import { z } from "zod"

export type ValueOf<T> = T[keyof T]

const NUL = "\u0000"

// Text that every store and encoding returns unchanged. NUL and unpaired surrogates would be refused or replaced.
export const isExactText = (text: string): boolean => !text.includes(NUL) && text.isWellFormed()
const EXACT_TEXT = "must not contain NUL or an unpaired surrogate"

// A refinement stays out of JSON Schema, where a vendor may refuse a pattern for it.
export const Id = z
  .string()
  .regex(/^\S+$/, "must be a non-empty ID without whitespace")
  .refine(isExactText, EXACT_TEXT)
export type Id = z.infer<typeof Id>

export const Text = z.string().regex(/\S/, "must not be blank").refine(isExactText, EXACT_TEXT)
export type Text = z.infer<typeof Text>

// Exactly what Date.toISOString() produces, so one instant has one spelling in request equality.
export const Timestamp = z.iso.datetime({ precision: 3 })
export type Timestamp = z.infer<typeof Timestamp>

// The part of an address behind the @, as one Google Workspace has it. In lower case, without its subdomains.
export const EmailDomain = z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, "must be one domain, such as example.com")
export type EmailDomain = z.infer<typeof EmailDomain>

export const ContentHash = z.string().regex(/^sha256:[0-9a-f]{64}$/, "must be sha256:<64 lowercase hex digits>")
export type ContentHash = z.infer<typeof ContentHash>

// Commit sequence of the one shared Belief Space. Zero means nothing has been committed yet.
export const Watermark = z.int().nonnegative()
export type Watermark = z.infer<typeof Watermark>

export const JsonValue = z.json()
export type JsonValue = z.infer<typeof JsonValue>

export const JsonSchema = z.record(z.string(), JsonValue)
export type JsonSchema = z.infer<typeof JsonSchema>

// One recorded event of one run attempt. It is operational evidence, never a Belief premise.
export const TraceRef = z.strictObject({ runId: Id, sequence: z.int().nonnegative() })
export type TraceRef = z.infer<typeof TraceRef>

export function hasDuplicates<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size !== items.length
}
