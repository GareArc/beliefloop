import { z } from "zod"
import { createDocument, type ZodOpenApiOperationObject, type ZodOpenApiPathsObject } from "zod-openapi"
import * as core from "@beliefloop/contracts"
import * as http from "@beliefloop/contracts/http"
import type { ApiOperations, Exchange, Operation } from "@beliefloop/contracts/http"
import { EXAMPLES, EXCHANGE_EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"

// The groups of operations, in the order of the documents.
export const API_GROUPS = {
  Members: { ...http.MEMBER_OPERATIONS, ...http.SESSION_OPERATIONS },
  "Setup and status": { ...http.SETUP_OPERATIONS, ...http.STATUS_OPERATIONS, ...http.CAPABILITY_OPERATIONS },
  "Session, findings and discussion": http.WORKSPACE_OPERATIONS,
  "Beliefs, sources, judgments, activity and search": http.EVIDENCE_OPERATIONS,
  Settings: http.SETTINGS_OPERATIONS,
  "Audit log": http.AUDIT_OPERATIONS,
  "Workspace and groups": http.ORGANIZATION_OPERATIONS,
  "Sign-in settings": http.SIGN_IN_OPERATIONS,
  Models: http.MODEL_OPERATIONS,
  Runtime: http.RUNTIME_OPERATIONS,
  "Belief explorer": http.EXPLORER_OPERATIONS,
  Analytics: http.ANALYTICS_OPERATIONS,
  Discovery: http.DISCOVERY_OPERATIONS,
  Assistant: http.ASSISTANT_OPERATIONS,
  Notifications: http.NOTIFICATION_OPERATIONS,
  Topics: http.TOPIC_OPERATIONS,
  "Data sources": { ...http.INTAKE_OPERATIONS, ...http.MATERIAL_OPERATIONS, ...http.INGESTION_PROGRESS_OPERATIONS, ...http.GITHUB_SETTINGS_OPERATIONS, ...http.GITHUB_DIAGNOSTICS_OPERATIONS },
}

// The library names a component after the ID in the global registry of Zod. A schema that the contracts export gets the
// name of its export. This stays out of the contracts, because an ID also changes the schemas that models receive.
for (const [id, value] of Object.entries({ ...core, ...http })) {
  if (!(value instanceof z.ZodType) || !/^[A-Z]/.test(id)) continue
  // A schema can bring a description of its own.
  const known = z.globalRegistry.get(value)
  if (!known?.id) z.globalRegistry.add(value, { ...known, id })
}
z.globalRegistry.add(http.BeliefKeyParam, { id: "BeliefKeyParam", description: "The ID of a Belief" })

const json = (schema: z.ZodType, example?: unknown) => ({ "application/json": { schema, ...(example !== undefined && { example }) } })
// Several examples, each with its name.
type NamedValues = Record<string, { summary?: string; value: unknown }>
const jsonOf = (schema: z.ZodType, examples: NamedValues) => ({ "application/json": { schema, examples } })
// The schema is that of the JSON in one `data` line. An example is the whole body, as it arrives.
const eventsOf = (schema: z.ZodType, examples: NamedValues) => ({
  "text/event-stream": { schema, examples: Object.fromEntries(Object.entries(examples).map(([name, { value, ...rest }]) => [name, { ...rest, value: (value as { type: string }[]).map(http.eventText).join("") }])) },
})
const EVENTS =
  "Server-sent events. `data` holds one event as JSON, and `event` repeats its `type`. The last one ends the answer. A line that begins with a colon only keeps the connection open. No event has an ID, and a stream cannot be resumed: after a lost connection read what was stored"

// One response for each code, so that an operation can name exactly those that it answers with.
const FAILURES: Record<http.ApiErrorCode, string> = {
  invalid_input: "The request breaks the contract, or it names something that cannot be used",
  unauthenticated: "Nobody is signed in, or the session is over. Navigate to `/api/auth/google/login`",
  forbidden: "The member may not do this, or the write came from another origin",
  not_found: "There is no such record",
  conflict: "The state changed meanwhile or does not allow it. Fetch the record again",
  unsupported: "This build does not support what was asked",
  not_implemented: "The operation is planned. A live server checks the request like any other and then says that the feature is pending",
  unavailable: "Something that is needed is down or not configured. Trying again can help",
  internal: "A defect of the server",
}
const exampleOf = (code: http.ApiErrorCode, message: string) => ({ error: { code, message, retryable: code === http.ApiErrorCode.Unavailable } })
const failureOf = (code: http.ApiErrorCode) => ({
  id: `Error_${code}`,
  description: FAILURES[code],
  content: json(http.ApiFailure, exampleOf(code, code === http.ApiErrorCode.NotImplemented ? http.PENDING_MESSAGE : FAILURES[code])),
})
const RESPONSES = Object.fromEntries(Object.values(http.ApiErrorCode).map(code => [code, failureOf(code)])) as Record<http.ApiErrorCode, ReturnType<typeof failureOf>>
const failuresOf = (codes: http.ApiErrorCode[]) => Object.fromEntries(codes.map(code => [http.API_ERROR_STATUS[code], RESPONSES[code]]))

// An operation that names examples of a failure shows those in place of the shared response.
const namedFailuresOf = (failures: Partial<Record<http.ApiErrorCode, Record<string, string>>>) =>
  Object.fromEntries(
    (Object.keys(failures) as http.ApiErrorCode[]).map(code => {
      const examples = Object.fromEntries(Object.entries(failures[code]!).map(([name, message]) => [name, { value: exampleOf(code, message) }]))
      return [http.API_ERROR_STATUS[code], { description: FAILURES[code], content: jsonOf(http.ApiFailure, examples) }]
    }),
  )

const SCHEME = "session"
const SETUP_SCHEME = "setup"
const AUTH_TAG = "Sign-in"

const describe = (...notes: (string | false)[]) => {
  const description = notes.filter(Boolean).join(" ")
  return description === "" ? {} : { description }
}

function operationOf(name: string, tag: string, definition: Operation<any, any, any, any>): ZodOpenApiOperationObject {
  const { summary, access, status, answers, params, query, body, response } = definition
  const example = EXAMPLES[name as keyof ApiOperations] as { body?: unknown; response: unknown }
  const { responses, failures = {} } = NAMED_EXAMPLES[name as keyof ApiOperations] ?? {}
  const all: NamedValues = { default: { value: example.response }, ...(responses as NamedValues | undefined) }
  const isStream = answers === http.AnswerKind.Events
  const content = isStream ? eventsOf(response, all) : responses ? jsonOf(response, all) : json(response, example.response)
  return {
    operationId: name,
    tags: [tag],
    summary,
    ...describe(access === http.Access.Admin && "Only for an Admin.", status === http.ImplementationStatus.Planned && "Planned: a live server answers 501, and a fixture server with the examples."),
    "x-access": access,
    "x-implementation-status": status,
    requestParams: { path: params, query },
    ...(!(body instanceof z.ZodUndefined) && { requestBody: { required: true, content: json(body, example.body) } }),
    responses: { 200: { description: isStream ? EVENTS : "The answer", content }, ...failuresOf(http.errorsOf(definition)), ...namedFailuresOf(failures) },
  }
}

// Who gets an answer from a request without a session.
const ADMITS: Record<Exchange["admits"], { security: Record<string, string[]>[]; note: string | false }> = {
  anyone: { security: [], note: false },
  setup: { security: [{ [SETUP_SCHEME]: [] }], note: "Only for whoever redeemed a setup code." },
  admin: { security: [{ [SCHEME]: [] }], note: "Only for an Admin." },
}

function exchangeOf(name: string, { method, summary, status, outcome, query, body, response, admits, errors }: Exchange<any, any, any>): ZodOpenApiOperationObject {
  const { InvalidInput, Forbidden, Internal, Unavailable } = http.ApiErrorCode
  const isWrite = method !== http.HttpMethod.Get
  const setCookie = { description: "Sets or clears a cookie that no script can read", schema: { type: "string" as const } }
  const location = { description: "Where the browser goes next", required: true, schema: { type: "string" as const } }
  const example = EXCHANGE_EXAMPLES[name as keyof typeof EXCHANGE_EXAMPLES] as { body?: unknown; response?: unknown } | undefined
  const { security, note } = ADMITS[admits]
  const codes = new Set([InvalidInput, ...(isWrite ? [Forbidden] : []), ...errors, Internal, Unavailable])
  return {
    operationId: name,
    tags: [AUTH_TAG],
    summary,
    ...describe(note),
    security,
    "x-access": admits,
    "x-implementation-status": http.ImplementationStatus.Implemented,
    requestParams: { query },
    ...(isWrite && { requestBody: { required: true, content: json(body, example?.body ?? {}) } }),
    responses: {
      [status]: {
        description: outcome,
        headers: { "Set-Cookie": setCookie, ...(status === 302 && { Location: location }) },
        ...(status === 200 && { content: json(response, example?.response) }),
      },
      ...failuresOf(Object.values(http.ApiErrorCode).filter(code => codes.has(code))),
    },
  }
}

// Gives the parameters the values of the examples, so that a tool can send every documented request as it stands.
function addParameterExamples<D extends { paths?: object }>(document: D): D {
  type Documented = { operationId: string; parameters?: { name: string; in: string; example?: unknown }[] }
  for (const { operationId, parameters = [] } of Object.values(document.paths ?? {}).flatMap(methods => Object.values(methods as Record<string, Documented>))) {
    const example = EXAMPLES[operationId as keyof ApiOperations] as { params?: Record<string, unknown>; query?: Record<string, unknown> } | undefined
    for (const parameter of parameters) {
      const value = (parameter.in === "path" ? example?.params : example?.query)?.[parameter.name]
      if (value !== undefined) parameter.example = value
    }
  }
  return document
}

// The HTTP contract as one OpenAPI document that refers to nothing outside of itself.
export function openApiDocument() {
  const paths: Record<string, ZodOpenApiPathsObject[string]> = {}
  const add = (route: { path: string; method: string }, operation: ZodOpenApiOperationObject) => {
    const path = route.path.replace(/:(\w+)/g, "{$1}")
    paths[path] = { ...paths[path], [route.method.toLowerCase()]: operation }
  }
  for (const [name, exchange] of Object.entries<Exchange<any, any, any>>(http.AUTH_EXCHANGES)) add(exchange, exchangeOf(name, exchange))
  for (const [tag, operations] of Object.entries(API_GROUPS)) {
    for (const [name, operation] of Object.entries<Operation<any, any, any, any>>(operations)) add(operation, operationOf(name, tag, operation))
  }
  const document = createDocument(
    {
      openapi: "3.1.0",
      info: {
        title: "BeliefLoop",
        version: "0.6.0",
        description:
          "Generated by `bun run docs:api` from the schemas that the server checks every request and every answer against. The examples are invented. Unknown fields are refused. A write needs `Content-Type: application/json`, also with an empty body. A person signs in with Google, and a cookie then identifies the session. A write from another origin than that of the server is refused. A cookie is only sent by a page of the same origin, so there is no CORS.",
      },
      servers: [{ url: "/", description: "The origin that serves the web client" }],
      security: [{ [SCHEME]: [] }],
      components: {
        securitySchemes: {
          [SCHEME]: {
            type: "apiKey",
            in: "cookie",
            name: http.SESSION_COOKIE,
            description: "Set by the sign-in: HttpOnly, SameSite=Lax and, with HTTPS, Secure. The browser sends it on its own. No other header, parameter or field selects a member.",
          },
          [SETUP_SCHEME]: {
            type: "apiKey",
            in: "cookie",
            name: http.SETUP_COOKIE,
            description: "Set by redeeming a setup code that an operator created at the command line of the server. It admits to the first setup and to a recovery, and to nothing else. It ends with the setup, or after a short time.",
          },
        },
      },
      tags: [AUTH_TAG, ...Object.keys(API_GROUPS)].map(name => ({ name })),
      paths,
    },
    {
      override: ({ zodSchema, jsonSchema }) => {
        // A record with one value for each member of an enum. As plain properties, the generated types know its keys.
        if (zodSchema instanceof z.ZodRecord && jsonSchema.required) {
          const { required, additionalProperties: value } = jsonSchema
          delete jsonSchema.propertyNames
          Object.assign(jsonSchema, { properties: Object.fromEntries(required.map(key => [key, value])), additionalProperties: false })
        }
        // A number in a URL arrives as text. Its limits stand on the checked side, which an input does not show by itself.
        if (zodSchema instanceof z.ZodPipe && zodSchema.in instanceof z.ZodNumber) {
          const { $schema: _, ...checked } = z.toJSONSchema(zodSchema.out as z.ZodType)
          Object.assign(jsonSchema, checked)
        }
      },
    },
  )
  return addParameterExamples(document)
}
