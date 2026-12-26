import { beliefKey, BeliefRef } from "@contracts"
import { AnswerKind, API_OPERATIONS, type ApiErrorCode, ApiFailure, type ApiOperations, AUTH_EXCHANGES, type EventsIn, HttpMethod, LAST_EVENTS, SIMULATED_MEMBER_HEADER } from "@contracts/http"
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

// The operations of `contracts/http` as typed functions: `api.getTicket({ params: { ticketId } })`. Method, path and
// schemas come from the table of the contract, so there is no other list of routes.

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

// Values as the program holds them: `unread: true`, `limit: 20`, `beliefKey: { belief_id, revision }`. They become text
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

export function urlOf(name: AnyName, { params = {}, query = {} }: AnyInput): string {
  const path = API_OPERATIONS[name].path.replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(textOf(params[key])))
  const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => (value === undefined ? [] : [[key, textOf(value)]])))
  return search.size > 0 ? `${path}?${search}` : path
}

const unreachable = () => new ApiRequestError(0, ClientErrorCode.Network, "The server cannot be reached", true)

function requestOf(name: AnyName, input: AnyInput, { signal, memberId = currentMemberId() }: CallOptions): [string, RequestInit] {
  const { method, answers } = API_OPERATIONS[name]
  const headers = new Headers({ Accept: answers === AnswerKind.Events ? "text/event-stream, application/json" : "application/json" })
  if (memberId !== null) headers.set(SIMULATED_MEMBER_HEADER, memberId)
  const init: RequestInit = { method, headers, signal }
  if (method !== HttpMethod.Get) {
    headers.set("Content-Type", "application/json")
    init.body = JSON.stringify(input.body ?? {})
  }
  return [urlOf(name, input), init]
}

// What an answer says that is no success.
function failureOf({ status }: Response, payload: unknown): ApiRequestError {
  const failure = ApiFailure.safeParse(payload)
  if (failure.success) return new ApiRequestError(status, failure.data.error.code, failure.data.error.message, failure.data.error.retryable)
  // The development proxy answers like this while no server runs behind it.
  if (status >= 500) return new ApiRequestError(status, ClientErrorCode.Network, `The server answered with status ${status}`, true)
  return new ApiRequestError(status, ClientErrorCode.Contract, `The server answered with status ${status}`, false)
}

const brokenContract = (name: AnyName, status: number, error: z.ZodError) =>
  new ApiRequestError(status, ClientErrorCode.Contract, `The answer of ${name} breaks the contract: ${z.prettifyError(error)}`, false)

async function call(name: OperationName, input: AnyInput = {}, options: CallOptions = {}): Promise<unknown> {
  const { signal } = options
  let response: Response
  let payload: unknown
  try {
    response = await fetch(...requestOf(name, input, options))
    payload = await response.json().catch(error => {
      if (signal?.aborted) throw error
      return undefined
    })
  } catch (error) {
    // A cancelled request is no failure. TanStack Query expects its error as it is.
    if (signal?.aborted) throw error
    throw unreachable()
  }
  if (!response.ok) throw failureOf(response, payload)
  const answer = API_OPERATIONS[name].response.safeParse(payload)
  if (!answer.success) throw brokenContract(name, response.status, answer.error)
  return answer.data
}

// The events of one answer, in their order, for as long as the caller goes on. Whatever refuses the request rejects before
// the first one, like every other operation. The last event says how it ended. If none does, the connection was lost, and
// that rejects as `network`: read what was stored and do not send the request again. `EventSource` cannot send a body.
export async function* eventsOf<K extends StreamName>(name: K, input: ApiInput<K>, options: CallOptions = {}): AsyncGenerator<ApiOutput<K>, void, undefined> {
  const { signal } = options
  const guarded = <T>(work: Promise<T>) =>
    work.catch(error => {
      throw signal?.aborted ? error : unreachable()
    })
  const response = await guarded(fetch(...requestOf(name, input as AnyInput, options)))
  if (!response.ok || !response.body) throw failureOf(response, await response.json().catch(() => undefined))
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let waiting = ""
  let last: string | undefined
  try {
    while (true) {
      const { done, value = "" } = await guarded(reader.read())
      const events = (waiting + value).split("\n\n")
      waiting = events.pop()!
      for (const event of events) {
        const data = event.split("\n").find(line => line.startsWith("data: "))
        // A comment that keeps the connection open.
        if (data === undefined) continue
        const answer = API_OPERATIONS[name].response.safeParse(jsonIn(data.slice("data: ".length)))
        if (!answer.success) throw brokenContract(name, response.status, answer.error)
        last = answer.data.type
        yield answer.data as ApiOutput<K>
      }
      if (!done) continue
      if (!LAST_EVENTS.has(last ?? "")) throw unreachable()
      return
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Undefined for what is no JSON, which breaks every contract.
function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// The sign-in is a navigation and no request of a script. Google sends the browser back to `returnTo`, a path of this server.
// If it did not work, `signInError` stands in that address.
export const signInUrl = (returnTo: string) => `${AUTH_EXCHANGES.signIn.path}?${new URLSearchParams({ returnTo })}`

// Ends the session on the server. Load the page again afterwards, so that nothing of the member stays in memory.
export async function signOut(): Promise<void> {
  const { method, path } = AUTH_EXCHANGES.signOut
  const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: "{}" })
  if (!response.ok) throw new HttpError(response.status, `The sign-out failed with status ${response.status}`)
}

export const api = Object.fromEntries(
  Object.keys(API_OPERATIONS).filter(name => API_OPERATIONS[name as AnyName].answers === AnswerKind.Json).map(name => [name, (input?: AnyInput, options?: CallOptions) => call(name as OperationName, input, options)]),
) as unknown as Api
