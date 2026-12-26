import { z } from "zod"
import { beliefKey, BeliefRef } from "../cognition/belief"
import { Id, Text, type ValueOf } from "../primitives"
import { Access, type Principal } from "./access"

// The HTTP surface of the workspace. These are views for a screen and no cognitive contracts: they embed the shapes of
// `contracts/` where one fits and add only what a screen needs. Every operation is one entry of a table, and the server,
// the typed client and the examples all derive from it.
//
// Conventions
// - JSON in and out. A write needs `Content-Type: application/json`, also with an empty body `{}`.
// - Times are UTC, exactly as `Date.toISOString()` writes them. A null says "not yet" or "none". A field that is unknown
//   says so by name and is never filled with a guess.
// - Stable IDs identify. `displayId` is a short label for people and is never accepted as an input.
// - An exact Belief revision is `{ belief_id, revision }` in a body and `<belief_id>@<revision>` in a path.
// - A person signs in with Google. Then the cookie `beliefloop_session` says who looks and acts. A script cannot read it,
//   and a browser sends it on its own. Nothing in a URL, a header or a body selects a member.
// - A write is refused if its `Origin` is not the public origin of the server. A client sends nothing extra for that.
// - Every operation needs a session. `access` says whether any active member may call it or only an Admin, and `status`
//   whether a live server can answer it.
// - Private candidates appear nowhere: not in a list, a count, a search, an activity or a link.
// - An operation with `answers: AnswerKind.Events` answers with server-sent events. See `AnswerKind`.

export const SESSION_COOKIE = "beliefloop_session"
export const SETUP_COOKIE = "beliefloop_setup"

export const ApiErrorCode = {
  // 400. The input breaks the contract, or it names a member that does not exist.
  InvalidInput: "invalid_input",
  // 401. Nobody is signed in, or the session is over. Offer the sign-in.
  Unauthenticated: "unauthenticated",
  // 403. The member may not do this, or the write came from another origin.
  Forbidden: "forbidden",
  // 404
  NotFound: "not_found",
  // 409. The state changed meanwhile, for example because somebody else resolved the Ticket. Fetch it again.
  Conflict: "conflict",
  // 422. This build does not support what was asked.
  Unsupported: "unsupported",
  // 501. The operation is agreed on and not built yet. See `ImplementationStatus`. Trying again does not help.
  NotImplemented: "not_implemented",
  // 503. Trying again can help.
  Unavailable: "unavailable",
  // 500
  Internal: "internal",
} as const
export type ApiErrorCode = ValueOf<typeof ApiErrorCode>

export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unsupported: 422,
  not_implemented: 501,
  unavailable: 503,
  internal: 500,
}

export const ApiFailure = z.strictObject({
  error: z.strictObject({ code: z.enum(ApiErrorCode), message: Text, retryable: z.boolean() }),
})
export type ApiFailure = z.infer<typeof ApiFailure>

// A handler rejects with this. Any other rejection becomes `internal`, without its message.
export class ApiError extends Error {
  override name = "ApiError"

  constructor(
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message)
  }
}

// - implemented: a real use case answers in a live server.
// - planned: the request, the answer and the examples are agreed on, and the use case is not built. A live server checks the
//   session, the origin, the permission and the input as always, and then answers 501 `not_implemented`. It never answers
//   with an example. A fixture server does, and it says in `GET /api/session` and in the header below that it is one.
// It says nothing about a missing key or a pause: those are states of an implemented operation.
export const ImplementationStatus = { Implemented: "implemented", Planned: "planned" } as const
export type ImplementationStatus = ValueOf<typeof ImplementationStatus>
export const PENDING_MESSAGE = "Feature pending"
// On every answer of the API: `live`, `replay` or `fixture`.
export const MODE_HEADER = "X-Execution-Mode"
// On every answer of a live server: the `correlationId` of what this request did, in the audit log and in the log of the server.
export const REQUEST_HEADER = "X-Request-Id"

export const HttpMethod = { Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH", Delete: "DELETE" } as const
export type HttpMethod = ValueOf<typeof HttpMethod>

// - json: one answer.
// - events: `text/event-stream`, for an answer that grows while somebody reads it. `response` is the schema of one event,
//   a union over `type` that includes `StreamFailed`. The request is checked first, so whatever refuses it is an ordinary
//   failure in JSON, a planned operation included. Afterwards the status is 200, and a failure is the last event.
//   Exactly one of `LAST_EVENTS` ends a stream, so one that ends without it was cut off on the way.
//   A comment line keeps the connection open while nothing happens. Events have no ID, and no stream can be resumed: what
//   it brings is also stored, and the client reads that instead. A client that leaves ends only its own stream.
export const AnswerKind = { Json: "json", Events: "events" } as const
export type AnswerKind = ValueOf<typeof AnswerKind>
export const StreamFailed = z.strictObject({ type: z.literal("failed"), error: ApiFailure.shape.error }).describe("The last event of a stream that could not be finished. The same error as in a failure in JSON")
export type StreamFailed = z.infer<typeof StreamFailed>
export const LAST_EVENTS: ReadonlySet<string> = new Set(["completed", "interrupted", "failed"])
// One event as it stands in the stream. JSON has no line break outside of its escapes, so `data` is always one line.
export const eventText = (event: { type: string }) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`

type Shape = z.ZodRawShape
export type Operation<P extends Shape = Shape, Q extends Shape = Shape, B extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType, S extends ImplementationStatus = ImplementationStatus, A extends AnswerKind = AnswerKind> = {
  method: HttpMethod
  // Parameters are written `:name`. A value is one path segment, percent-encoded.
  path: `/api/${string}`
  summary: string
  access: typeof Access.Member | typeof Access.Admin
  status: S
  answers: A
  // The failures that it can answer with, beside those that follow from its shape. See `errorsOf`.
  errors: ApiErrorCode[]
  params: z.ZodObject<P>
  query: z.ZodObject<Q>
  body: B
  response: R
}

const none = z.strictObject({})

// An operation is implemented unless it says `status: ImplementationStatus.Planned`.
export function operation<
  R extends z.ZodType,
  P extends Shape = {},
  Q extends Shape = {},
  B extends z.ZodType = z.ZodUndefined,
  const S extends ImplementationStatus = typeof ImplementationStatus.Implemented,
  const A extends AnswerKind = typeof AnswerKind.Json,
>(definition: Pick<Operation, "method" | "path" | "summary"> & Partial<Pick<Operation, "access" | "errors">> & { params?: P; query?: Q; body?: B; response: R; status?: S; answers?: A }): Operation<P, Q, B, R, S, A> {
  return {
    access: Access.Member,
    status: ImplementationStatus.Implemented as S,
    answers: AnswerKind.Json as A,
    errors: [],
    ...definition,
    params: definition.params ? z.strictObject(definition.params) : (none as never),
    query: definition.query ? z.strictObject(definition.query) : (none as never),
    body: (definition.body ?? z.undefined()) as B,
  }
}

// Every failure that an operation can answer with.
export function errorsOf({ method, access, errors, params, status }: Operation<any, any, any, any>): ApiErrorCode[] {
  const { InvalidInput, Unauthenticated, Forbidden, NotFound, NotImplemented, Internal, Unavailable } = ApiErrorCode
  const isRefusable = access === Access.Admin || method !== HttpMethod.Get
  const hasSubject = Object.keys(params.shape).length > 0
  const found = new Set([InvalidInput, Unauthenticated, ...(isRefusable ? [Forbidden] : []), ...(hasSubject ? [NotFound] : []), ...(status === ImplementationStatus.Planned ? [NotImplemented] : []), ...errors, Internal, Unavailable])
  return Object.values(ApiErrorCode).filter(code => found.has(code))
}

export type Operations = Record<string, Operation<any, any, any, any>>
// What a caller passes. Fields with a default can be left out.
export type OperationInput<O extends Operation<any, any, any, any>> = {
  params: z.input<O["params"]>
  query: z.input<O["query"]>
  body: z.input<O["body"]>
}
// What a handler receives, already validated.
export type HandlerInput<O extends Operation<any, any, any, any>> = {
  params: z.output<O["params"]>
  query: z.output<O["query"]>
  body: z.output<O["body"]>
  // Who is signed in. `viewerId` is the ID of the same member.
  principal: Principal
  viewerId: Id
}
// One answer, or one event of an operation that answers with events.
export type OperationResult<O extends Operation<any, any, any, any>> = z.input<O["response"]>
export type OperationAnswer<O extends Operation<any, any, any, any>> = O["answers"] extends typeof AnswerKind.Events ? AsyncIterable<OperationResult<O>> : OperationResult<O>
// The application service of one group of operations. A handler takes validated input and returns the response body,
// or the events in their order. It rejects before the first event if it refuses the request.
export type Handlers<T extends Operations> = { [K in keyof T]: (input: HandlerInput<T[K]>) => Promise<OperationAnswer<T[K]>> }
// The names of the operations that answer with events.
export type EventsIn<T extends Operations> = { [K in keyof T]: T[K]["answers"] extends typeof AnswerKind.Events ? K : never }[keyof T]
// The names of the operations of a group that a live server has to answer.
export type ImplementedIn<T extends Operations> = { [K in keyof T]: T[K]["status"] extends typeof ImplementationStatus.Planned ? never : K }[keyof T]
// What a live server binds. A planned operation has no handler, so the delivery layer answers for it.
export type LiveHandlers<T extends Operations> = Pick<Handlers<T>, ImplementedIn<T>>

// A request that needs no session, because it leads to one: a step of the sign-in or of the first setup. It may set or
// clear cookies, and its handler checks whatever admits it.
export type Exchange<Q extends Shape = Shape, B extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = {
  method: HttpMethod
  path: `/api/${string}`
  summary: string
  // 302 answers with `Location`: a browser goes there by navigation, and no script calls it with `fetch`. 204 answers with
  // nothing, and 200 with `response`.
  status: 200 | 204 | 302
  // What the answer means, for the documents.
  outcome: string
  // Unknown parameters are ignored, because the identity provider adds some of its own.
  query: z.ZodObject<Q>
  body: B
  response: R
  // Who gets an answer, for the documents: anyone, whoever redeemed a setup code, or an Admin with a session.
  admits: "anyone" | "setup" | "admin"
  // Beside those that follow from its shape.
  errors: ApiErrorCode[]
}
export function exchange<Q extends Shape = {}, B extends z.ZodType = z.ZodUndefined, R extends z.ZodType = z.ZodUndefined>(
  definition: Pick<Exchange, "method" | "path" | "summary" | "status" | "outcome"> & Partial<Pick<Exchange, "admits" | "errors">> & { query?: Q; body?: B; response?: R },
): Exchange<Q, B, R> {
  return {
    admits: "anyone",
    errors: [],
    ...definition,
    query: z.object(definition.query ?? ({} as Q)),
    body: (definition.body ?? z.undefined()) as B,
    response: (definition.response ?? z.undefined()) as R,
  }
}
export type Exchanges = Record<string, Exchange<any, any, any>>
export type Cookies = Readonly<Record<string, string>>
// The delivery layer adds HttpOnly, SameSite=Lax and, with HTTPS, Secure. Zero seconds remove the cookie.
export type CookieChange = { name: string; value: string; maxAgeSeconds: number; path?: string }
export type ExchangeInput<E extends Exchange<any, any, any>> = { query: z.output<E["query"]>; body: z.output<E["body"]>; cookies: Cookies }
export type ExchangeResult<E extends Exchange<any, any, any> = Exchange<any, any, any>> = { location?: string; cookies?: CookieChange[]; body?: z.input<E["response"]> }
export type ExchangeHandlers<T extends Exchanges> = { [K in keyof T]: (input: ExchangeInput<T[K]>) => Promise<ExchangeResult<T[K]>> }

// Query values arrive as text.
export const queryNumber = (schema: z.ZodType<number, number>) => z.coerce.number().pipe(schema)
export const queryFlag = z.enum(["true", "false"]).transform(value => value === "true")

export const PAGE_LIMIT = { default: 50, max: 200 } as const
export const pageQuery = {
  limit: queryNumber(z.int().min(1).max(PAGE_LIMIT.max)).default(PAGE_LIMIT.default),
  offset: queryNumber(z.int().nonnegative()).default(0),
}
// `total` counts everything that the filters let through. A row that is added meanwhile can move others to the next page,
// so a client removes duplicates by ID.
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({ items: z.array(item), total: z.int().nonnegative(), limit: z.int().positive(), offset: z.int().nonnegative() })

// `<belief_id>@<revision>` in a path.
export const BeliefKeyParam = z.string().transform((text, context): BeliefRef => {
  const at = text.lastIndexOf("@")
  const parsed = BeliefRef.safeParse({ belief_id: text.slice(0, at), revision: Number(text.slice(at + 1)) })
  if (parsed.success && beliefKey(parsed.data) === text) return parsed.data
  context.addIssue({ code: "custom", message: "must be <belief_id>@<revision>" })
  return z.NEVER
})

export const DisplayKind = { Finding: "F", Belief: "B", Judgment: "J", Source: "S" } as const
export type DisplayKind = ValueOf<typeof DisplayKind>

// A short label derived from the stable ID, so nothing has to store it and it is the same everywhere. Two records can
// share one, which is why it is only shown.
export function displayId(kind: DisplayKind, id: Id): string {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(id)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return `${kind}-${hash.toString(36).toUpperCase().padStart(5, "0").slice(-5)}`
}

