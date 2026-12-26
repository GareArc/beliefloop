import { Hono } from "hono"
import { hasDuplicates, OperationError, OperationErrorCode } from "../../contracts"
import {
  API_ERROR_STATUS,
  type ApiFailure,
  ApiError,
  ApiErrorCode,
  type Handlers,
  HttpMethod,
  MEMBER_HEADER,
  type Operation,
  type Operations,
} from "../../contracts/http"
import type { Log } from "../shared/log"

export type ApiOptions = {
  log: Log
  // The member that a request names, or the default one for null. Null if there is no such member.
  memberOf(id: string | null): { id: string } | null
  // The OpenAPI document of these operations, served as it is.
  document?: object
}

type AnyOperation = Operation<any, any, any, any>
type AnyHandler = (input: { params: unknown; query: unknown; body: unknown; viewerId: string }) => Promise<unknown>

const MAX_BODY_BYTES = 1024 * 1024

const TRANSLATED: Partial<Record<OperationErrorCode, ApiErrorCode>> = {
  [OperationErrorCode.InvalidInput]: ApiErrorCode.InvalidInput,
  [OperationErrorCode.UnsupportedCapability]: ApiErrorCode.Unsupported,
  [OperationErrorCode.Misconfigured]: ApiErrorCode.Unsupported,
  [OperationErrorCode.Unavailable]: ApiErrorCode.Unavailable,
  [OperationErrorCode.Timeout]: ApiErrorCode.Unavailable,
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  const code = error instanceof OperationError ? TRANSLATED[error.code] : undefined
  return code ? new ApiError(code, (error as Error).message) : new ApiError(ApiErrorCode.Internal, "Something went wrong on the server")
}

const failureOf = ({ code, message }: ApiError): ApiFailure => ({
  error: { code, message, retryable: code === ApiErrorCode.Unavailable },
})

const invalid = (message: string) => new ApiError(ApiErrorCode.InvalidInput, message)

async function bodyOf(request: Request, method: HttpMethod): Promise<unknown> {
  if (method === HttpMethod.Get) return undefined
  // A page of another origin cannot send this type without a preflight, which nobody answers here.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw invalid("Send application/json")
  const bytes = await request.arrayBuffer()
  if (bytes.byteLength > MAX_BODY_BYTES) {
    throw invalid(`The request has ${bytes.byteLength} bytes, and the limit is ${MAX_BODY_BYTES}. A document has a lower limit, which the capabilities of the data sources name.`)
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    throw invalid("The body is not JSON")
  }
}

// Turns the table of operations into routes. A route validates, calls its handler and validates the answer. Everything
// else is the work of the application service behind the handler.
export function createApi<T extends Operations>(operations: T, handlers: Handlers<T>, { log, memberOf, document }: ApiOptions): Hono {
  const api = new Hono()
  for (const [name, definition] of Object.entries<AnyOperation>(operations)) {
    const handler = handlers[name as keyof T] as unknown as AnyHandler
    api.on(definition.method, definition.path, async context => {
      try {
        const member = memberOf(context.req.header(MEMBER_HEADER) ?? null)
        if (!member) throw invalid(`${MEMBER_HEADER} names no member of this workspace`)
        const queries = [...new URL(context.req.url).searchParams]
        if (hasDuplicates(queries, ([key]) => key)) throw invalid("A query parameter stands twice")
        const parsed = {
          params: definition.params.safeParse(context.req.param()),
          query: definition.query.safeParse(Object.fromEntries(queries)),
          body: definition.body.safeParse(await bodyOf(context.req.raw, definition.method)),
        }
        for (const [part, { success, error }] of Object.entries(parsed)) {
          if (!success) throw invalid(`${part}: ${error.issues.map(({ path, message }: { path: PropertyKey[]; message: string }) => `${path.join(".")} ${message}`.trim()).join("; ")}`)
        }
        const result = await handler({ params: parsed.params.data, query: parsed.query.data, body: parsed.body.data, viewerId: member.id })
        const answer = definition.response.safeParse(result)
        if (!answer.success) {
          log("api_answer_invalid", { operation: name, issues: answer.error.issues.map(({ path, code }: { path: PropertyKey[]; code: string }) => `${path.join(".")} ${code}`) })
          throw new ApiError(ApiErrorCode.Internal, "The server built an answer that breaks its own contract")
        }
        return context.json(answer.data as object, 200, { "Cache-Control": "no-store" })
      } catch (error) {
        const failure = toApiError(error)
        if (failure.code === ApiErrorCode.Internal && !(error instanceof ApiError)) {
          log("api_failed", { operation: name, code: error instanceof OperationError ? error.code : "defect", name: (error as Error)?.name })
        }
        return context.json(failureOf(failure), API_ERROR_STATUS[failure.code] as 400, { "Cache-Control": "no-store" })
      }
    })
  }
  if (document) api.get("/api/openapi.json", context => context.json(document))
  api.all("/api/*", context => context.json(failureOf(new ApiError(ApiErrorCode.NotFound, "There is no such operation")), 404))
  return api
}

// Handlers of a group that this build does not have yet. They say so and never invent an answer.
export function notBuilt<T extends Operations>(operations: T): Handlers<T> {
  const refuse = async () => {
    throw new ApiError(ApiErrorCode.Unsupported, "This build does not offer this operation yet")
  }
  return Object.fromEntries(Object.keys(operations).map(name => [name, refuse])) as unknown as Handlers<T>
}
