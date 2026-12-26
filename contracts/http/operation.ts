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
// - Every operation needs a session. `access` says whether any active member may call it or only an Admin.
// - Private candidates appear nowhere: not in a list, a count, a search, an activity or a link.

export const SESSION_COOKIE = "beliefloop_session"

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

export const HttpMethod = { Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH", Delete: "DELETE" } as const
export type HttpMethod = ValueOf<typeof HttpMethod>

type Shape = z.ZodRawShape
export type Operation<P extends Shape = Shape, Q extends Shape = Shape, B extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = {
  method: HttpMethod
  // Parameters are written `:name`. A value is one path segment, percent-encoded.
  path: `/api/${string}`
  summary: string
  access: typeof Access.Member | typeof Access.Admin
  // The failures that it can answer with, beside those that follow from its shape. See `errorsOf`.
  errors: ApiErrorCode[]
  params: z.ZodObject<P>
  query: z.ZodObject<Q>
  body: B
  response: R
}

const none = z.strictObject({})

export function operation<R extends z.ZodType, P extends Shape = {}, Q extends Shape = {}, B extends z.ZodType = z.ZodUndefined>(
  definition: Pick<Operation, "method" | "path" | "summary"> & Partial<Pick<Operation, "access" | "errors">> & { params?: P; query?: Q; body?: B; response: R },
): Operation<P, Q, B, R> {
  return {
    access: Access.Member,
    errors: [],
    ...definition,
    params: definition.params ? z.strictObject(definition.params) : (none as never),
    query: definition.query ? z.strictObject(definition.query) : (none as never),
    body: (definition.body ?? z.undefined()) as B,
  }
}

// Every failure that an operation can answer with.
export function errorsOf({ method, access, errors, params }: Operation<any, any, any, any>): ApiErrorCode[] {
  const { InvalidInput, Unauthenticated, Forbidden, NotFound, Internal, Unavailable } = ApiErrorCode
  const isRefusable = access === Access.Admin || method !== HttpMethod.Get
  const hasSubject = Object.keys(params.shape).length > 0
  const found = new Set([InvalidInput, Unauthenticated, ...(isRefusable ? [Forbidden] : []), ...(hasSubject ? [NotFound] : []), ...errors, Internal, Unavailable])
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
export type OperationResult<O extends Operation<any, any, any, any>> = z.input<O["response"]>
// The application service of one group of operations. A handler takes validated input and returns the response body.
export type Handlers<T extends Operations> = { [K in keyof T]: (input: HandlerInput<T[K]>) => Promise<OperationResult<T[K]>> }

// A step of the sign-in. It needs no session, answers without a body and may set or clear cookies. A browser goes to a
// redirect by navigation, and no script calls one with `fetch`.
export type Exchange<Q extends Shape = Shape, B extends z.ZodType = z.ZodType> = {
  method: HttpMethod
  path: `/api/${string}`
  summary: string
  // 302 answers with `Location`, and 204 with nothing.
  status: 302 | 204
  // What the answer means, for the documents.
  outcome: string
  // Unknown parameters are ignored, because the identity provider adds some of its own.
  query: z.ZodObject<Q>
  body: B
}
export function exchange<Q extends Shape = {}, B extends z.ZodType = z.ZodUndefined>(
  definition: Omit<Exchange, "query" | "body"> & { query?: Q; body?: B },
): Exchange<Q, B> {
  return { ...definition, query: z.object(definition.query ?? ({} as Q)), body: (definition.body ?? z.undefined()) as B }
}
export type Exchanges = Record<string, Exchange<any, any>>
export type Cookies = Readonly<Record<string, string>>
// The delivery layer adds HttpOnly, SameSite=Lax and, with HTTPS, Secure. Zero seconds remove the cookie.
export type CookieChange = { name: string; value: string; maxAgeSeconds: number; path?: string }
export type ExchangeInput<E extends Exchange<any, any>> = { query: z.output<E["query"]>; body: z.output<E["body"]>; cookies: Cookies }
export type ExchangeResult = { location?: string; cookies?: CookieChange[] }
export type ExchangeHandlers<T extends Exchanges> = { [K in keyof T]: (input: ExchangeInput<T[K]>) => Promise<ExchangeResult> }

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

