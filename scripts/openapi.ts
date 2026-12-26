import { z } from "zod"
import { createDocument, type ZodOpenApiOperationObject, type ZodOpenApiPathsObject } from "zod-openapi"
import * as core from "../contracts"
import * as http from "../contracts/http"
import type { ApiOperations, Exchange, Operation } from "../contracts/http"
import { EXAMPLES } from "../contracts/http/examples"

// The groups of operations, in the order of the documents.
export const API_GROUPS = {
  Members: http.MEMBER_OPERATIONS,
  "Setup and status": { ...http.SETUP_OPERATIONS, ...http.STATUS_OPERATIONS },
  "Session, findings and discussion": http.WORKSPACE_OPERATIONS,
  "Beliefs, sources, judgments, activity and search": http.EVIDENCE_OPERATIONS,
  Topics: http.TOPIC_OPERATIONS,
  "Data sources": http.INTAKE_OPERATIONS,
}

// The library names a component after the ID in the global registry of Zod. A schema that the contracts export gets the
// name of its export. This stays out of the contracts, because an ID also changes the schemas that models receive.
for (const [id, value] of Object.entries({ ...core, ...http })) {
  if (value instanceof z.ZodType && /^[A-Z]/.test(id) && !z.globalRegistry.has(value)) z.globalRegistry.add(value, { id })
}
z.globalRegistry.add(http.BeliefKeyParam, { id: "BeliefKeyParam", description: "An exact revision, `<belief_id>@<revision>`" })

const json = (schema: z.ZodType, example?: unknown) => ({ "application/json": { schema, ...(example !== undefined && { example }) } })

// One response for each code, so that an operation can name exactly those that it answers with.
const FAILURES: Record<http.ApiErrorCode, string> = {
  invalid_input: "The request breaks the contract, or it names something that cannot be used",
  unauthenticated: "Nobody is signed in, or the session is over. Navigate to `/api/auth/google/login`",
  forbidden: "The member may not do this, or the write came from another origin",
  not_found: "There is no such record",
  conflict: "The state changed meanwhile or does not allow it. Fetch the record again",
  unsupported: "This build does not support what was asked",
  unavailable: "Something that is needed is down or not configured. Trying again can help",
  internal: "A defect of the server",
}
const failureOf = (code: http.ApiErrorCode) => ({
  id: `Error_${code}`,
  description: FAILURES[code],
  content: json(http.ApiFailure, { error: { code, message: FAILURES[code], retryable: code === http.ApiErrorCode.Unavailable } }),
})
const RESPONSES = Object.fromEntries(Object.values(http.ApiErrorCode).map(code => [code, failureOf(code)])) as Record<http.ApiErrorCode, ReturnType<typeof failureOf>>
const failuresOf = (codes: http.ApiErrorCode[]) => Object.fromEntries(codes.map(code => [http.API_ERROR_STATUS[code], RESPONSES[code]]))

const SCHEME = "session"
const AUTH_TAG = "Sign-in"

function operationOf(name: string, tag: string, definition: Operation<any, any, any, any>): ZodOpenApiOperationObject {
  const { summary, access, params, query, body, response } = definition
  const example = EXAMPLES[name as keyof ApiOperations] as { body?: unknown; response: unknown }
  return {
    operationId: name,
    tags: [tag],
    summary,
    ...(access === http.Access.Admin && { description: "Only for an Admin." }),
    "x-access": access,
    requestParams: { path: params, query },
    ...(!(body instanceof z.ZodUndefined) && { requestBody: { required: true, content: json(body, example.body) } }),
    responses: { 200: { description: "The answer", content: json(response, example.response) }, ...failuresOf(http.errorsOf(definition)) },
  }
}

function exchangeOf(name: string, { method, summary, status, outcome, query, body }: Exchange<any, any>): ZodOpenApiOperationObject {
  const { InvalidInput, Forbidden, Internal, Unavailable } = http.ApiErrorCode
  const isWrite = method !== http.HttpMethod.Get
  const setCookie = { description: "Sets or clears a cookie that no script can read", schema: { type: "string" as const } }
  const location = { description: "Where the browser goes next", required: true, schema: { type: "string" as const } }
  return {
    operationId: name,
    tags: [AUTH_TAG],
    summary,
    security: [],
    requestParams: { query },
    ...(isWrite && { requestBody: { required: true, content: json(body, {}) } }),
    responses: {
      [status]: { description: outcome, headers: { "Set-Cookie": setCookie, ...(status === 302 && { Location: location }) } },
      ...failuresOf([InvalidInput, ...(isWrite ? [Forbidden] : []), Internal, Unavailable]),
    },
  }
}

// The HTTP contract as one OpenAPI document that refers to nothing outside of itself.
export function openApiDocument() {
  const paths: Record<string, ZodOpenApiPathsObject[string]> = {}
  const add = (route: { path: string; method: string }, operation: ZodOpenApiOperationObject) => {
    const path = route.path.replace(/:(\w+)/g, "{$1}")
    paths[path] = { ...paths[path], [route.method.toLowerCase()]: operation }
  }
  for (const [name, exchange] of Object.entries<Exchange<any, any>>(http.AUTH_EXCHANGES)) add(exchange, exchangeOf(name, exchange))
  for (const [tag, operations] of Object.entries(API_GROUPS)) {
    for (const [name, operation] of Object.entries<Operation<any, any, any, any>>(operations)) add(operation, operationOf(name, tag, operation))
  }
  return createDocument(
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
}
