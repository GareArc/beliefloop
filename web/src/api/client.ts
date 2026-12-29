import * as sdk from "@beliefloop/api"
import { beliefKey, BeliefRef } from "@beliefloop/contracts"
import {
  AnswerKind,
  API_OPERATIONS,
  type ApiErrorCode,
  ApiFailure,
  type ApiOperations,
  AUTH_EXCHANGES,
  type ConnectionTest,
  type EventsIn,
  HttpMethod,
  type SetupProgress,
  type SetupStatus,
  SIMULATED_MEMBER_HEADER,
} from "@beliefloop/contracts/http"
import { z } from "zod"
import { currentMemberId } from "@/api/viewer"

const ComponentReadiness = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
})

export const ReadinessReport = z.object({
  ready: z.boolean(),
  core: ComponentReadiness.optional(),
  memory: ComponentReadiness.optional(),
})
export type ReadinessReport = z.infer<typeof ReadinessReport>

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "HttpError"
  }
}

export async function fetchJson<T>(url: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: "application/json", ...init?.headers },
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new HttpError(response.status, `Request to ${url} failed with status ${response.status}`)
  }
  return schema.parse(payload)
}

// `/readyz` returns structured JSON for both 200 (ready) and 503 (degraded).
export async function fetchReadiness(signal?: AbortSignal): Promise<{ status: number; report: ReadinessReport }> {
  const response = await fetch("/readyz", { signal, headers: { Accept: "application/json" } })
  const payload: unknown = await response.json()
  return { status: response.status, report: ReadinessReport.parse(payload) }
}

// The operations of `contracts/http` as typed functions: `api.getTicket({ params: { ticketId } })`. The generated SDK in
// `openapi` sends them. It checks no answer, so this file adds that, the values of the program instead of text, and one
// error for everything that can go wrong.

// Beside the codes of the contract: nobody answered, or the answer is none that this client knows.
export const ClientErrorCode = { Network: "network", Contract: "contract" } as const
export type ApiRequestErrorCode = ApiErrorCode | (typeof ClientErrorCode)[keyof typeof ClientErrorCode]

export class ApiRequestError extends HttpError {
  override name = "ApiRequestError"

  constructor(
    // 0 if there was no answer.
    status: number,
    readonly code: ApiRequestErrorCode,
    message: string,
    // Whether the same request can succeed later. A write may have arrived even so: fetch again before repeating one.
    readonly retryable: boolean,
  ) {
    super(status, message)
  }
}

export const hasCode = (error: unknown, code: ApiRequestErrorCode): error is ApiRequestError => error instanceof ApiRequestError && error.code === code

// An operation that answers with events is read with `eventsOf` and is no part of `api`.
export type StreamName = EventsIn<ApiOperations>
export type OperationName = Exclude<keyof ApiOperations, StreamName>
type AnyName = OperationName | StreamName
// One answer, or one event.
export type ApiOutput<K extends AnyName> = z.output<ApiOperations[K]["response"]>

// Values as the program holds them: `unread: true`, `limit: 20`, `beliefId: { belief_id }`. They become text
// in the URL. What has a default in the contract can be left out.
type Values<S extends z.ZodType> = { [F in keyof z.input<S>]: F extends keyof z.output<S> ? z.output<S>[F] : never }
type Part<Name extends string, T> = {} extends T ? { [N in Name]?: T } : { [N in Name]: T }
type BodyPart<T> = [T] extends [undefined] ? { body?: undefined } : Part<"body", T>
export type ApiInput<K extends AnyName> = Part<"params", Values<ApiOperations[K]["params"]>> &
  Part<"query", Values<ApiOperations[K]["query"]>> &
  BodyPart<z.input<ApiOperations[K]["body"]>>
type AnyInput = { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }

export type CallOptions = { signal?: AbortSignal; memberId?: string | null }
type Arguments<K extends OperationName> = {} extends ApiInput<K> ? [input?: ApiInput<K>, options?: CallOptions] : [input: ApiInput<K>, options?: CallOptions]
export type Api = { [K in OperationName]: (...args: Arguments<K>) => Promise<ApiOutput<K>> }

const textOf = (value: unknown): string => {
  const ref = BeliefRef.safeParse(value)
  return ref.success ? beliefKey(ref.data) : String(value)
}

const textsOf = (values: Record<string, unknown> = {}) =>
  Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (value === undefined ? [] : [[key, textOf(value)]])))

const client = sdk.createClient({ baseUrl: location.origin })
// Every operation has its function in the SDK. The compiler loses the link to its types once the name is a variable.
type Answer<T> = { data?: T; error?: unknown; response?: Response }
const functions: Record<AnyName, unknown> = sdk
const functionOf = <T>(name: AnyName) => functions[name] as (options: object) => Promise<Answer<T>>

const unreachable = () => new ApiRequestError(0, ClientErrorCode.Network, "The server cannot be reached", true)

function optionsOf(name: AnyName, { params, query, body }: AnyInput, { signal, memberId = currentMemberId() }: CallOptions) {
  const { method, answers } = API_OPERATIONS[name]
  const isWrite = method !== HttpMethod.Get
  const headers = {
    Accept: answers === AnswerKind.Events ? "text/event-stream, application/json" : "application/json",
    ...(isWrite && { "Content-Type": "application/json" }),
    ...(memberId !== null && { [SIMULATED_MEMBER_HEADER]: memberId }),
  }
  return { client, signal, headers, path: textsOf(params), query: textsOf(query), ...(isWrite && { body: body ?? {} }) }
}

// What an answer says that is no success.
function failureOf(status: number, payload: unknown): ApiRequestError {
  const failure = ApiFailure.safeParse(payload)
  if (failure.success) return new ApiRequestError(status, failure.data.error.code, failure.data.error.message, failure.data.error.retryable)
  // The development proxy answers like this while no server runs behind it.
  if (status >= 500) return new ApiRequestError(status, ClientErrorCode.Network, `The server answered with status ${status}`, true)
  return new ApiRequestError(status, ClientErrorCode.Contract, `The server answered with status ${status}`, false)
}

const brokenContract = (name: AnyName, status: number, error: z.ZodError) =>
  new ApiRequestError(status, ClientErrorCode.Contract, `The answer of ${name} breaks the contract: ${z.prettifyError(error)}`, false)

async function call(name: OperationName, input: AnyInput = {}, options: CallOptions = {}): Promise<unknown> {
  const { data, error, response } = await functionOf(name)({ ...optionsOf(name, input, options), parseAs: "json" })
  // A cancelled request is no failure. TanStack Query expects its reason as it is.
  if (error !== undefined) options.signal?.throwIfAborted()
  if (!response) throw unreachable()
  if (!response.ok) throw failureOf(response.status, error)
  // Without data here, the answer is no JSON, which breaks every contract.
  const answer = API_OPERATIONS[name].response.safeParse(data)
  if (!answer.success) throw brokenContract(name, response.status, answer.error)
  return answer.data
}

// The events of one answer, in their order, for as long as the caller goes on. Whatever refuses the request rejects before
// the first one, like every other operation. The last event says how it ended. If none does, the connection was lost, and
// that rejects as `network`: read what was stored and do not send the request again. `EventSource` cannot send a body.
export async function* eventsOf<K extends StreamName>(name: K, input: ApiInput<K>, options: CallOptions = {}): AsyncGenerator<ApiOutput<K>, void, undefined> {
  const { data, error, response } = await functionOf<AsyncIterable<unknown>>(name)(optionsOf(name, input as AnyInput, options))
  if (error !== undefined) options.signal?.throwIfAborted()
  if (!response) throw unreachable()
  if (!data) throw failureOf(response.status, error)
  const read = (event: unknown) => {
    const answer = API_OPERATIONS[name].response.safeParse(event)
    if (!answer.success) throw brokenContract(name, response.status, answer.error)
    return answer.data as ApiOutput<K>
  }
  try {
    for await (const event of data) yield read(event)
  } catch (failure) {
    options.signal?.throwIfAborted()
    if (failure instanceof ApiRequestError) throw failure
    // An event that is no JSON.
    if (failure instanceof SyntaxError) read(undefined)
    throw unreachable()
  }
}

// The sign-in is a navigation and no request of a script. Google sends the browser back to `returnTo`, a path of this server.
// If it did not work, `signInError` stands in that address.
export const signInUrl = (returnTo: string) => `${AUTH_EXCHANGES.signIn.path}?${new URLSearchParams({ returnTo })}`
export const startSetupSignInUrl = (returnTo: string) => `${AUTH_EXCHANGES.startSetupSignIn.path}?${new URLSearchParams({ returnTo })}`
export const activateSignInSettingsUrl = (returnTo: string) => `${AUTH_EXCHANGES.activateSignInSettings.path}?${new URLSearchParams({ returnTo })}`

// Ends the session on the server. Load the page again afterwards, so that nothing of the member stays in memory.
export async function signOut(): Promise<void> {
  const { response } = await sdk.signOut({ client, body: {} })
  if (!response) throw unreachable()
  if (!response.ok) throw new HttpError(response.status, `The sign-out failed with status ${response.status}`)
}

async function callExchange<T>(
  name: string,
  schema: z.ZodType<T>,
  invoke: (opts: { client: typeof client; signal?: AbortSignal; headers: Record<string, string>; parseAs: "json" }) => Promise<Answer<unknown>>,
  isWrite: boolean,
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(isWrite && { "Content-Type": "application/json" }),
  }
  const { data, error, response } = await invoke({ client, signal, headers, parseAs: "json" })
  if (error !== undefined) signal?.throwIfAborted()
  if (!response) throw unreachable()
  if (!response.ok) throw failureOf(response.status, error)
  const answer = schema.safeParse(data)
  if (!answer.success) {
    throw new ApiRequestError(response.status, ClientErrorCode.Contract, `The answer of ${name} breaks the contract: ${z.prettifyError(answer.error)}`, false)
  }
  return answer.data
}

export type SaveSetupSignInInput = z.input<typeof AUTH_EXCHANGES.saveSetupSignIn.body>

// Auth setup exchanges (`AUTH_EXCHANGES`) used before a session exists (initial setup and recovery at `/setup`).
export const authSetup = {
  getStatus: (options?: { signal?: AbortSignal }): Promise<SetupStatus> =>
    callExchange("getSetupStatus", AUTH_EXCHANGES.getSetupStatus.response, opts => sdk.getSetupStatus(opts), false, options?.signal),
  redeemCode: (body: { code: string }, options?: { signal?: AbortSignal }): Promise<SetupProgress> =>
    callExchange("redeemSetupCode", AUTH_EXCHANGES.redeemSetupCode.response, opts => sdk.redeemSetupCode({ ...opts, body }), true, options?.signal),
  getSignIn: (options?: { signal?: AbortSignal }): Promise<SetupProgress> =>
    callExchange("getSetupSignIn", AUTH_EXCHANGES.getSetupSignIn.response, opts => sdk.getSetupSignIn(opts), false, options?.signal),
  saveSignIn: (body: SaveSetupSignInInput, options?: { signal?: AbortSignal }): Promise<SetupProgress> =>
    callExchange("saveSetupSignIn", AUTH_EXCHANGES.saveSetupSignIn.response, opts => sdk.saveSetupSignIn({ ...opts, body }), true, options?.signal),
  testSignIn: (options?: { signal?: AbortSignal }): Promise<ConnectionTest> =>
    callExchange("testSetupSignIn", AUTH_EXCHANGES.testSetupSignIn.response, opts => sdk.testSetupSignIn({ ...opts, body: {} }), true, options?.signal),
}

export const api = Object.fromEntries(
  Object.keys(API_OPERATIONS).filter(name => API_OPERATIONS[name as AnyName].answers === AnswerKind.Json).map(name => [name, (input?: AnyInput, options?: CallOptions) => call(name as OperationName, input, options)]),
) as unknown as Api
