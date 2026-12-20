import { SQL } from "bun"
import { DrizzleQueryError } from "drizzle-orm"
import { OperationError, OperationErrorCode } from "../../../contracts"

// `constraint` is the violated constraint, so that an adapter can tell an expected race from a bad write.
export class DatabaseError extends OperationError {
  override name = "DatabaseError"

  constructor(
    code: OperationErrorCode,
    message: string,
    readonly constraint?: string,
  ) {
    super(code, message)
  }
}

const QUERY_CANCELLED = "57014"

// By SQLSTATE class. Everything else is `unavailable`, which tells a writer that it must check what happened.
const CODE_BY_CLASS: Readonly<Record<string, OperationErrorCode>> = {
  "22": OperationErrorCode.InvalidInput,
  "23": OperationErrorCode.InvalidInput,
  "28": OperationErrorCode.Misconfigured,
  "3D": OperationErrorCode.Misconfigured,
  "42": OperationErrorCode.Misconfigured,
}

// The original error is dropped on purpose. Drizzle's message holds the bound values, and PostgreSQL's message and
// detail can hold stored values, user names and hosts. Errors that did not come from the database pass unchanged.
export function translateDatabaseError(error: unknown): unknown {
  const reported = error instanceof DrizzleQueryError ? error.cause : error
  if (reported instanceof OperationError) return reported
  if (reported instanceof SQL.PostgresError) return fromPostgres(reported)
  if (error instanceof DrizzleQueryError || error instanceof SQL.SQLError || error instanceof AggregateError) {
    return new DatabaseError(OperationErrorCode.Unavailable, "The database call failed for an unrecognized reason")
  }
  return error
}

export async function translated<T>(work: () => PromiseLike<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw translateDatabaseError(error)
  }
}

// Bun reports the SQLSTATE in `errno`, and only for an error that the server sent.
function fromPostgres({ errno, code, constraint }: SQL.PostgresError): DatabaseError {
  if (errno === undefined) {
    return new DatabaseError(OperationErrorCode.Unavailable, `The database connection failed (${code})`)
  }
  const sqlState = String(errno)
  const failure =
    sqlState === QUERY_CANCELLED
      ? OperationErrorCode.Timeout
      : (CODE_BY_CLASS[sqlState.slice(0, 2)] ?? OperationErrorCode.Unavailable)
  const violated = constraint ? `, constraint ${constraint}` : ""
  return new DatabaseError(failure, `PostgreSQL reported SQLSTATE ${sqlState}${violated}`, constraint || undefined)
}
