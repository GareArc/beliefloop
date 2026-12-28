import { Hono } from "hono"
import { parse as parseCookies, serialize } from "hono/utils/cookie"
import { hasDuplicates, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import {
  AnswerKind,
  API_ERROR_STATUS,
  type ApiFailure,
  ApiError,
  ApiErrorCode,
  type CookieChange,
  type Cookies,
  errorsOf,
  eventText,
  ExecutionMode,
  type Exchange,
  type ExchangeHandlers,
  type ExchangeResult,
  type Exchanges,
  type Handlers,
  HttpMethod,
  ImplementationStatus,
  isAllowed,
  LAST_EVENTS,
  type LiveHandlers,
  MODE_HEADER,
  type Operation,
  type Operations,
  PENDING_MESSAGE,
  type Principal,
  REQUEST_HEADER,
  SIMULATED_MEMBER_HEADER,
  type StreamFailed,
} from "@beliefloop/contracts/http"
import type { Log } from "../shared/log"
import type { RequestScope } from "../shared/request-scope"
import type { z } from "zod"

// What a request brings to say who sent it. Only a simulated identity reads `simulatedMember`.
export type Credentials = { cookies: Cookies; simulatedMember: string | null }

export type ApiOptions<E extends Exchanges = Exchanges> = {
  log: Log
  // Rejects with `unauthenticated` if nobody is signed in.
  authenticate(credentials: Credentials): Promise<Principal>
  // The steps of the sign-in, which need no session.
  exchanges?: { operations: E; handlers: ExchangeHandlers<E> }
  // The origin that browsers use, for example `https://beliefloop.example.com`. A write from another one is refused, and
  // cookies are only sent over HTTPS if it has it. Null for a simulated identity, which has no cookie to protect.
  publicOrigin: string | null
  // On every answer, so that nobody takes an example for a fact. Only a `fixture` answers a planned operation, with the
  // handler that it brings for it. Any other server refuses it, whatever it was given.
  mode?: ExecutionMode
  // Gives each request an ID, which its records, its log lines and its answer have in common.
  requests?: RequestScope
  // Hears of a write that a member without the role asked for.
  refused?(principal: Principal, operation: string): Promise<void>
  // The OpenAPI document of these operations, served as it is.
  document?: object
}

type AnyOperation = Operation<any, any, any, any>
type AnyHandler = (input: { params: unknown; query: unknown; body: unknown; principal: Principal; viewerId: string }) => Promise<unknown>
type AnyExchange = (input: { query: unknown; body: unknown; cookies: Cookies }) => Promise<ExchangeResult>

const MAX_BODY_BYTES = 1024 * 1024
// Bun closes a connection on which nothing was sent for ten seconds.
const KEEP_ALIVE_MS = 5000

const TRANSLATED: Partial<Record<OperationErrorCode, ApiErrorCode>> = {
  [OperationErrorCode.InvalidInput]: ApiErrorCode.InvalidInput,
  [OperationErrorCode.UnsupportedCapability]: ApiErrorCode.Unsupported,
  // An operator has to act, for example after a wrong database password. The build does support the operation.
  [OperationErrorCode.Misconfigured]: ApiErrorCode.Unavailable,
  [OperationErrorCode.Paused]: ApiErrorCode.Unavailable,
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

const forbidden = (message: string) => new ApiError(ApiErrorCode.Forbidden, message)

function queryOf(url: string): Record<string, string> {
  const queries = [...new URL(url).searchParams]
  if (hasDuplicates(queries, ([key]) => key)) throw invalid("A query parameter stands twice")
  return Object.fromEntries(queries)
}

// Returns the parsed parts, or rejects with every problem of the first part that has one.
function parseAll(parts: Record<string, { success: boolean; data?: unknown; error?: any }>): Record<string, unknown> {
  for (const [part, { success, error }] of Object.entries(parts)) {
    if (!success) throw invalid(`${part}: ${error.issues.map(({ path, message }: { path: PropertyKey[]; message: string }) => `${path.join(".")} ${message}`.trim()).join("; ")}`)
  }
  return Object.fromEntries(Object.entries(parts).map(([part, { data }]) => [part, data]))
}

// Turns the table of operations into routes. A route checks who asks and whether they may, validates, calls its handler
// and validates the answer. Everything else is the work of the application service behind the handler.
export function createApi<T extends Operations, E extends Exchanges = Exchanges>(operations: T, handlers: LiveHandlers<T> | Handlers<T>, options: ApiOptions<E>): Hono {
  const { log, authenticate, exchanges, publicOrigin, document, requests, mode = ExecutionMode.Live } = options
  const api = new Hono()
  const headers = () => {
    const id = requests?.id()
    return { "Cache-Control": "no-store", [MODE_HEADER]: mode, ...(id && { [REQUEST_HEADER]: id }) }
  }
  if (requests) api.use("/api/*", (_, next) => requests.run(next))

  // A browser names the page that a write comes from. A program that is no browser can leave it out, and it brings no
  // cookie of somebody else.
  function checkOrigin({ method, headers }: Request): void {
    const origin = headers.get("origin")
    if (method === HttpMethod.Get || publicOrigin === null || origin === null || origin === publicOrigin) return
    throw forbidden("This write comes from another origin than PUBLIC_BASE_URL names")
  }

  const setCookie = ({ name, value, maxAgeSeconds, path = "/" }: CookieChange) =>
    serialize(name, value, { path, maxAge: maxAgeSeconds, httpOnly: true, sameSite: "Lax", secure: publicOrigin?.startsWith("https://") ?? false })

  function failureFrom(name: string, error: unknown, declared: ApiErrorCode[] | null): ApiError {
    const failure = toApiError(error)
    if (failure.code === ApiErrorCode.Internal && !(error instanceof ApiError)) {
      log("api_failed", { operation: name, ...(requests && { requestId: requests.id() }), code: error instanceof OperationError ? error.code : "defect", name: (error as Error)?.name })
    }
    if (declared && !declared.includes(failure.code)) log("api_error_undeclared", { operation: name, code: failure.code })
    return failure
  }

  function failed(name: string, error: unknown, declared: ApiErrorCode[] | null): Response {
    const failure = failureFrom(name, error, declared)
    return Response.json(failureOf(failure), { status: API_ERROR_STATUS[failure.code], headers: headers() })
  }

  function checkedAnswer(name: string, schema: z.ZodType, result: unknown): unknown {
    const answer = schema.safeParse(result)
    if (answer.success) return answer.data
    log("api_answer_invalid", { operation: name, issues: answer.error.issues.map(({ path, code }) => `${path.join(".")} ${code}`) })
    throw new ApiError(ApiErrorCode.Internal, "The server built an answer that breaks its own contract")
  }

  // The events in their order, each checked like an answer. One that breaks the contract, or a handler that breaks off, ends
  // the stream with `failed`, and nothing comes after the last event. A client that leaves ends the iteration and nothing else.
  function streamed(name: string, schema: z.ZodType, events: AsyncIterable<unknown>, declared: ApiErrorCode[]): Response {
    const encoder = new TextEncoder()
    const iterator = events[Symbol.asyncIterator]()
    let isOver = false
    let keepAlive: ReturnType<typeof setInterval> | undefined
    const end = () => {
      isOver = true
      clearInterval(keepAlive)
    }
    // An iteration that waits for its next event only ends with it, so nobody waits for that.
    const leave = () => void Promise.resolve(iterator.return?.()).catch(() => {})
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        keepAlive = setInterval(() => controller.enqueue(encoder.encode(": keep-alive\n\n")), KEEP_ALIVE_MS)
      },
      async pull(controller) {
        try {
          const { done, value } = await iterator.next()
          if (isOver) return
          if (done) throw new ApiError(ApiErrorCode.Internal, "The answer broke off")
          const event = checkedAnswer(name, schema, value) as { type: string }
          controller.enqueue(encoder.encode(eventText(event)))
          if (!LAST_EVENTS.has(event.type)) return
          leave()
        } catch (error) {
          if (isOver) return
          const event: StreamFailed = { type: "failed", ...failureOf(failureFrom(name, error, declared)) }
          controller.enqueue(encoder.encode(eventText(event)))
          leave()
        }
        end()
        controller.close()
      },
      cancel() {
        end()
        leave()
      },
    })
    // A proxy that collects an answer before it passes it on would hold every event back.
    return new Response(body, { headers: { ...headers(), "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" } })
  }

  for (const [name, definition] of Object.entries<Exchange<any, any, any>>(exchanges?.operations ?? {})) {
    const handler = exchanges!.handlers[name as keyof E] as unknown as AnyExchange
    api.on(definition.method, definition.path, async context => {
      try {
        checkOrigin(context.req.raw)
        const parsed = parseAll({
          query: definition.query.safeParse(queryOf(context.req.url)),
          body: definition.body.safeParse(await bodyOf(context.req.raw, definition.method)),
        }) as { query: unknown; body: unknown }
        const { location, cookies = [], body } = await handler({ ...parsed, cookies: cookiesOf(context.req.raw) })
        const answer = new Headers(headers())
        if (location !== undefined) answer.set("Location", location)
        for (const cookie of cookies) answer.append("Set-Cookie", setCookie(cookie))
        if (definition.status !== 200) return new Response(null, { status: definition.status, headers: answer })
        return Response.json(checkedAnswer(name, definition.response, body), { headers: answer })
      } catch (error) {
        return failed(name, error, null)
      }
    })
  }

  for (const [name, definition] of Object.entries<AnyOperation>(operations)) {
    const isBuilt = definition.status === ImplementationStatus.Implemented || mode === ExecutionMode.Fixture
    const handler = isBuilt ? ((handlers as Record<string, unknown>)[name] as AnyHandler) : pending
    const declared = errorsOf(definition)
    api.on(definition.method, definition.path, async context => {
      try {
        checkOrigin(context.req.raw)
        const principal = await authenticate({ cookies: cookiesOf(context.req.raw), simulatedMember: context.req.header(SIMULATED_MEMBER_HEADER) ?? null })
        if (!isAllowed(principal, definition.access)) {
          if (definition.method !== HttpMethod.Get) await options.refused?.(principal, name)
          throw forbidden("Only an Admin may do this")
        }
        const parsed = parseAll({
          params: definition.params.safeParse(context.req.param()),
          query: definition.query.safeParse(queryOf(context.req.url)),
          body: definition.body.safeParse(await bodyOf(context.req.raw, definition.method)),
        }) as { params: unknown; query: unknown; body: unknown }
        const result = await handler({ ...parsed, principal, viewerId: principal.memberId })
        if (definition.answers === AnswerKind.Events) return streamed(name, definition.response, result as AsyncIterable<unknown>, declared)
        return context.json(checkedAnswer(name, definition.response, result) as object, 200, headers())
      } catch (error) {
        return failed(name, error, declared)
      }
    })
  }
  if (document) api.get("/api/openapi.json", context => context.json(document))
  api.all("/api/*", context => context.json(failureOf(new ApiError(ApiErrorCode.NotFound, "There is no such operation")), 404))
  return api
}

const cookiesOf = (request: Request): Cookies => parseCookies(request.headers.get("cookie") ?? "")

// The answer to a planned operation, once the request has passed every check of an ordinary one.
const pending: AnyHandler = async () => {
  throw new ApiError(ApiErrorCode.NotImplemented, PENDING_MESSAGE)
}

// Handlers for a test that binds only some of the services. They say so and never invent an answer.
export function notBuilt<T extends Operations>(operations: T): Handlers<T> {
  const refuse = async () => {
    throw new ApiError(ApiErrorCode.Unsupported, "This build does not offer this operation yet")
  }
  return Object.fromEntries(Object.keys(operations).map(name => [name, refuse])) as unknown as Handlers<T>
}
