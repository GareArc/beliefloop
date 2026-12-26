import { API_ERROR_STATUS, API_OPERATIONS, ApiFailure, AssistantEvent, type ApiOperations, AUTH_EXCHANGES, type Exchange, type ExchangeResult, HttpMethod, type OperationInput, type OperationResult, SESSION_COOKIE } from "../../contracts/http"
import { eventsIn } from "../requests"
import type { PersonName } from "./people"

type Name = keyof ApiOperations
type Input<K extends Name> = { params?: object; query?: object; body?: OperationInput<ApiOperations[K]>["body"] }
export type Refused = { status: number; code: string; message: string }
type Documented = Record<string, Record<string, { operationId: string; responses: Record<string, object> }>>

// A browser as far as the server can tell: it keeps cookies, follows the sign-in and sends its origin with a write. Every
// answer is parsed with the schema of the contract, and its status has to stand in the OpenAPI document of the server.
export function createBrowsers(base: string, doubles: string) {
  let declared: Map<string, Set<number>> | null = null
  const used = new Map<string, Set<number>>()

  async function note(name: string, status: number): Promise<void> {
    if (!declared) {
      const { paths } = (await (await fetch(`${base}/api/openapi.json`)).json()) as { paths: Documented }
      declared = new Map(Object.values(paths).flatMap(path => Object.values(path)).map(({ operationId, responses }) => [operationId, new Set(Object.keys(responses).map(Number))]))
    }
    if (!declared.get(name)?.has(status)) throw new Error(`${name} answered with ${status}, which the OpenAPI document does not declare`)
    used.set(name, (used.get(name) ?? new Set()).add(status))
  }

  function browser() {
    const jar = new Map<string, string>()
    const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ")

    async function request(path: string, init: RequestInit = {}): Promise<Response> {
      const response = await fetch(`${base}${path}`, { redirect: "manual", ...init, headers: { Cookie: cookie(), ...(init.headers as Record<string, string>) } })
      for (const text of response.headers.getSetCookie()) {
        const [pair = "", ...attributes] = text.split("; ")
        const at = pair.indexOf("=")
        const isOver = attributes.some(attribute => /^max-age=0$/i.test(attribute))
        if (isOver) jar.delete(pair.slice(0, at))
        else jar.set(pair.slice(0, at), pair.slice(at + 1))
      }
      return response
    }

    async function send<K extends Name>(name: K, { params = {}, query = {}, body }: Input<K> = {}, headers: Record<string, string> = {}): Promise<{ status: number; payload: unknown }> {
      const { method, path } = API_OPERATIONS[name]
      const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(String(value))), path as string)
      const search = new URLSearchParams(Object.entries(query).map(([key, value]): [string, string] => [key, String(value)]))
      const write = method === HttpMethod.Get ? {} : { body: JSON.stringify(body ?? {}), headers: { "Content-Type": "application/json", Origin: base, ...headers } }
      const response = await request(`${url}?${search}`, { method, headers, ...write })
      await note(name, response.status)
      return { status: response.status, payload: await response.json() }
    }

    async function call<K extends Name>(name: K, input?: Input<K>): Promise<OperationResult<ApiOperations[K]>> {
      const { status, payload } = await send(name, input)
      if (status !== 200) throw new Error(`${name} answered with ${status}: ${JSON.stringify(payload)}`)
      return API_OPERATIONS[name].response.parse(payload) as OperationResult<ApiOperations[K]>
    }

    async function refused<K extends Name>(name: K, input?: Input<K>, headers?: Record<string, string>): Promise<Refused> {
      const { status, payload } = await send(name, input, headers)
      if (status === 200) throw new Error(`${name} was not refused`)
      const { code, message } = ApiFailure.parse(payload).error
      if (API_ERROR_STATUS[code] !== status) throw new Error(`${name} answered ${code} with ${status}`)
      return { status, code, message }
    }

    // Asks the assistant and reads the whole answer, event by event.
    async function ask(conversationId: string, text: string): Promise<AssistantEvent[]> {
      const path = API_OPERATIONS.askAssistant.path.replace(":conversationId", encodeURIComponent(conversationId))
      const response = await request(path, { method: HttpMethod.Post, headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ text }) })
      await note("askAssistant", response.status)
      if (response.status !== 200) throw new Error(`askAssistant answered with ${response.status}: ${await response.text()}`)
      return eventsIn(await response.text()).map(event => AssistantEvent.parse(event))
    }

    // A step of the first setup, which needs no session.
    async function step<K extends "getSetupStatus" | "redeemSetupCode" | "getSetupSignIn" | "saveSetupSignIn" | "testSetupSignIn">(name: K, body: object = {}): Promise<{ status: number; body: NonNullable<ExchangeResult<(typeof AUTH_EXCHANGES)[K]>["body"]> }> {
      const { method, path, response: schema } = AUTH_EXCHANGES[name] as Exchange
      const init = method === HttpMethod.Get ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: base } }
      const response = await request(path, { method, ...init })
      await note(name, response.status)
      const payload = await response.json()
      return { status: response.status, body: (response.status === 200 ? schema.parse(payload) : payload) as never }
    }

    // Without a check against the contract, for a server of an earlier version.
    async function raw(method: string, path: string, body?: object): Promise<any> {
      const response = await request(path, { method, ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: base } }) })
      if (!response.ok) throw new Error(`${path} answered with ${response.status}: ${await response.text()}`)
      return response.json()
    }

    // Returns where the browser ends. The simulated Google answers as the given person at once.
    async function signIn(person: PersonName, returnTo = "/", by: "signIn" | "startSetupSignIn" | "activateSignInSettings" = "signIn"): Promise<string> {
      const start = await request(`${AUTH_EXCHANGES[by].path}?${new URLSearchParams({ returnTo })}`)
      await note(by, start.status)
      const google = new URL(start.headers.get("Location")!)
      // The server did not even begin.
      if (google.origin === base) return google.pathname + google.search
      google.searchParams.set("as", person)
      const consent = await fetch(`${doubles}${google.pathname}${google.search}`, { headers: { Host: google.host }, redirect: "manual" })
      const back = new URL(consent.headers.get("Location")!)
      if (back.origin !== base) throw new Error(`Google sends the browser to ${back.origin}`)
      const end = await request(`${back.pathname}${back.search}`)
      await note("completeSignIn", end.status)
      const home = new URL(end.headers.get("Location")!)
      if (home.origin !== base) throw new Error(`The server sends the browser to ${home.origin}`)
      return home.pathname + home.search
    }

    async function signOut(): Promise<number> {
      const { status } = await request(AUTH_EXCHANGES.signOut.path, { method: AUTH_EXCHANGES.signOut.method, headers: { "Content-Type": "application/json", Origin: base }, body: "{}" })
      await note("signOut", status)
      return status
    }

    return { jar, call, refused, ask, signIn, signOut, step, raw, session: () => jar.get(SESSION_COOKIE) }
  }
  // Another version answers from now on.
  const forget = () => {
    declared = null
  }
  return { browser, used, forget }
}
export type Browser = ReturnType<ReturnType<typeof createBrowsers>["browser"]>
