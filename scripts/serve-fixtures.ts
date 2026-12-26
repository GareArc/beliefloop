import { API_OPERATIONS, AUTH_EXCHANGES, ExecutionMode } from "../contracts/http"
import { EXAMPLES } from "../contracts/http/examples"
import openApi from "../openapi/openapi.json"
import { simulatedIdentity } from "../src/application/identity"
import type { People } from "../src/application/people"
import { createApi } from "../src/http/api"
import { createFixtureWorkspace } from "../src/http/fixture-workspace"
import { logToConsole as log } from "../src/shared/log"

// Serves the examples of the HTTP contract, for work on screens without a database or a model. Everything is invented,
// and `GET /api/session` says so. Read state, comments, resolutions, pins, the completed setup and each welcome are kept
// until it stops. Nobody signs in: the first member looks, or the one that the header X-Member-Id names. Signing out and in
// only shows and hides the session.
const { members, groups } = EXAMPLES.listMembers.response
const people: People = { find: async id => members.find(member => member.id === id) ?? null, directory: async () => ({ members, historical: [], groups }) }
const { authenticate, exchanges, publicOrigin } = simulatedIdentity(people)
// Only this mode answers what is still planned.
const options = { mode: ExecutionMode.Fixture, log, authenticate, exchanges: { operations: AUTH_EXCHANGES, handlers: exchanges }, publicOrigin, document: openApi }
const api = createApi(API_OPERATIONS, createFixtureWorkspace(), options)
const server = Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT ?? 3000), fetch: api.fetch })
log("serving_fixtures", { url: `${server.url}api/session` })
