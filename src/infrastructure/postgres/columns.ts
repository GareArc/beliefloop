import { sql } from "drizzle-orm"
import { customType } from "drizzle-orm/pg-core"
import { OperationError, OperationErrorCode } from "../../../contracts"

const NUL = "\u0000"

// PostgreSQL rejects NUL, and the driver silently replaces a lone surrogate. Use this for every text column, so that
// stored text is either exactly what was written or refused.
export const exactText = customType<{ data: string }>({
  dataType: () => "text",
  toDriver(value) {
    if (value.includes(NUL) || !value.isWellFormed()) {
      throw new OperationError(OperationErrorCode.InvalidInput, "Text contains a character that cannot be stored exactly")
    }
    return value
  },
})

export const bytes = customType<{ data: Uint8Array<ArrayBuffer> }>({
  dataType: () => "bytea",
  fromDriver: value => new Uint8Array(value as Uint8Array),
})

// The contract's Timestamp: a UTC string with milliseconds.
export const instant = customType<{ data: string; driverData: string | Date }>({
  dataType: () => "timestamp(3) with time zone",
  fromDriver: value => new Date(value).toISOString(),
})

// Drizzle's own json() and jsonb() store a JSON string that contains the document, because Bun SQL encodes it again.
export const json = customType<{ data: unknown }>({
  dataType: () => "json",
  toDriver: value => sql`${JSON.stringify(value)}::text::json`,
})

export const jsonb = customType<{ data: unknown }>({
  dataType: () => "jsonb",
  toDriver: value => sql`${JSON.stringify(value)}::text::jsonb`,
})
