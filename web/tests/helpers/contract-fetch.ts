import {
  AnswerKind,
  API_OPERATIONS,
  type ApiErrorCode,
  type ApiOperations,
  type AssistantEvent,
  AUTH_EXCHANGES,
  eventText,
  type SetupStatus,
} from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { expect, vi } from "vitest"

export type OperationKey = keyof ApiOperations
export type AuthExchangeKey = "getSetupStatus" | "redeemSetupCode" | "getSetupSignIn" | "saveSetupSignIn" | "testSetupSignIn" | "signOut"
export type MockEndpointKey = OperationKey | AuthExchangeKey

export type MockRequestContext = {
  request: Request
  params: Record<string, string>
  query: Record<string, string>
  body: unknown
}

export type MockHandler = (ctx: MockRequestContext) => Response | Promise<Response>

const OPERATION_NAMES = Object.keys(API_OPERATIONS) as OperationKey[]
const isStream = (name: OperationKey) => API_OPERATIONS[name].answers === AnswerKind.Events

const AUTH_ROUTES: Record<AuthExchangeKey, { method: string; path: string }> = {
  getSetupStatus: { method: AUTH_EXCHANGES.getSetupStatus.method, path: AUTH_EXCHANGES.getSetupStatus.path },
  redeemSetupCode: { method: AUTH_EXCHANGES.redeemSetupCode.method, path: AUTH_EXCHANGES.redeemSetupCode.path },
  getSetupSignIn: { method: AUTH_EXCHANGES.getSetupSignIn.method, path: AUTH_EXCHANGES.getSetupSignIn.path },
  saveSetupSignIn: { method: AUTH_EXCHANGES.saveSetupSignIn.method, path: AUTH_EXCHANGES.saveSetupSignIn.path },
  testSetupSignIn: { method: AUTH_EXCHANGES.testSetupSignIn.method, path: AUTH_EXCHANGES.testSetupSignIn.path },
  signOut: { method: AUTH_EXCHANGES.signOut.method, path: AUTH_EXCHANGES.signOut.path },
}
const AUTH_NAMES = Object.keys(AUTH_ROUTES) as AuthExchangeKey[]

export const DEFAULT_SETUP_STATUS: SetupStatus = {
  authentication: "google",
  initialized: true,
  codeRedeemed: false,
  callbackUrl: "http://localhost:5173/api/auth/google/callback",
  problems: [],
}

export function apiErrorResponse(status: number, code: ApiErrorCode, message: string, retryable = false): Response {
  return Response.json({ error: { code, message, retryable } }, { status })
}

function matchOperation(method: string, pathname: string): OperationKey | undefined {
  const parts = pathname.split("/")
  const fits = (path: string) => {
    const pattern = path.split("/")
    return pattern.length === parts.length && pattern.every((part, index) => part.startsWith(":") || part === parts[index])
  }
  const found = OPERATION_NAMES.filter(name => API_OPERATIONS[name].method === method && fits(API_OPERATIONS[name].path))
  // A path without a parameter is more exact than one with it.
  return found.toSorted((a, b) => API_OPERATIONS[a].path.split(":").length - API_OPERATIONS[b].path.split(":").length)[0]
}

function matchAuthExchange(method: string, pathname: string): AuthExchangeKey | undefined {
  return AUTH_NAMES.find(name => AUTH_ROUTES[name].method === method && AUTH_ROUTES[name].path === pathname)
}

// Finds the operation of a request, checks what was sent against the contract and answers with the example.
export async function answerFromContract(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url)
  const parts = pathname.split("/")
  const name = matchOperation(request.method, pathname)
  if (!name) return Response.json({ error: { code: "not_found", message: "No such operation", retryable: false } }, { status: 404 })
  const { path, query, body, ...rest } = API_OPERATIONS[name]
  const params = Object.fromEntries(
    path.split("/").flatMap((part, index) => (part.startsWith(":") ? [[part.slice(1), decodeURIComponent(parts[index]!)]] : [])),
  )
  if ("params" in rest) rest.params.parse(params)
  query.parse(Object.fromEntries(searchParams))
  if (request.method !== "GET") {
    expect(request.headers.get("Content-Type")).toBe("application/json")
    body.parse(await request.json())
  }
  const { response } = EXAMPLES[name]
  if (!isStream(name)) return Response.json(response)
  return new Response((response as AssistantEvent[]).map(eventText).join(""), { headers: { "Content-Type": "text/event-stream" } })
}

export type ContractFetchController = {
  seen: Request[]
  setHandler: (key: MockEndpointKey, handler: MockHandler) => void
  clearHandler: (key: MockEndpointKey) => void
  reset: () => void
  restore: () => void
}

// Installs a contract-validated global `fetch` stub for Hook and UI tests.
// Every unmatched API operation validates inputs against `API_OPERATIONS` and replies with `EXAMPLES`.
export function installContractFetch(initialHandlers: Partial<Record<MockEndpointKey, MockHandler>> = {}): ContractFetchController {
  const handlers = new Map<MockEndpointKey, MockHandler>(
    Object.entries(initialHandlers).filter((entry): entry is [MockEndpointKey, MockHandler] => entry[1] !== undefined),
  )
  const seen: Request[] = []

  const dispatch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(typeof input === "string" ? new URL(input, location.origin) : input, init)
    seen.push(request.clone())

    const { pathname, searchParams } = new URL(request.url)
    const query = Object.fromEntries(searchParams)

    const authKey = matchAuthExchange(request.method, pathname)
    if (authKey) {
      const body =
        request.method === "GET"
          ? undefined
          : await request
              .clone()
              .json()
              .catch(() => undefined)
      const override = handlers.get(authKey)
      if (override) return override({ request, params: {}, query, body })
      if (authKey === "getSetupStatus") return Response.json(DEFAULT_SETUP_STATUS)
      if (authKey === "signOut") return new Response(null, { status: 204 })
      return Response.json({ error: { code: "not_found", message: `No default mock for ${authKey}`, retryable: false } }, { status: 404 })
    }

    const opKey = matchOperation(request.method, pathname)
    if (opKey) {
      const { path, query: querySchema, body: bodySchema, ...rest } = API_OPERATIONS[opKey]
      const parts = pathname.split("/")
      const params = Object.fromEntries(
        path.split("/").flatMap((part, index) => (part.startsWith(":") ? [[part.slice(1), decodeURIComponent(parts[index]!)]] : [])),
      )
      if ("params" in rest) rest.params.parse(params)
      querySchema.parse(query)
      let parsedBody: unknown
      if (request.method !== "GET") {
        expect(request.headers.get("Content-Type")).toBe("application/json")
        parsedBody = bodySchema.parse(await request.clone().json())
      }
      const override = handlers.get(opKey)
      if (override) return override({ request, params, query, body: parsedBody })

      const { response } = EXAMPLES[opKey]
      if (!isStream(opKey)) return Response.json(response)
      return new Response((response as AssistantEvent[]).map(eventText).join(""), { headers: { "Content-Type": "text/event-stream" } })
    }

    return Response.json({ error: { code: "not_found", message: `Unknown route: ${request.method} ${pathname}`, retryable: false } }, { status: 404 })
  }

  vi.stubGlobal("fetch", dispatch)

  return {
    seen,
    setHandler(key, handler) {
      handlers.set(key, handler)
    },
    clearHandler(key) {
      handlers.delete(key)
    },
    reset() {
      seen.length = 0
      handlers.clear()
      for (const [key, handler] of Object.entries(initialHandlers)) {
        if (handler) handlers.set(key as MockEndpointKey, handler)
      }
    },
    restore() {
      vi.unstubAllGlobals()
    },
  }
}
