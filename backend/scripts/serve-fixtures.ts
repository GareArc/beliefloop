import { API_OPERATIONS, AUTH_EXCHANGES, ExecutionMode } from "@beliefloop/contracts/http"
import openApi from "@beliefloop/api/openapi.json"
import { simulatedIdentity } from "../src/application/identity"
import type { People } from "../src/application/people"
import { createApi } from "../src/http/api"
import { createFixtureSignIn, FIXTURE_CODE } from "../src/http/fixture-sign-in"
import { createFixtureWorkspace, withSettingsOverview } from "../src/http/fixture-workspace"
import { logToConsole as log } from "../src/shared/log"

// Serves the examples of the HTTP contract, for work on screens without a database or a model. Everything is invented,
// and `GET /api/session` says so. Read state, comments, resolutions, pins, members, groups, inboxes, the completed
// setup and each welcome are kept until it stops. Nobody signs in: the first member looks, or the one that the header
// X-Member-Id names. Signing out and in only shows and hides the session. With `--setup` it starts before the first setup,
// and the code is in its first line.
const workspace = createFixtureWorkspace()
// As they are now, so that another role or a disabled member counts from the next request.
const directory = () => workspace.listMembers({} as never)
const people: People = { find: async id => (await directory()).members.find(member => member.id === id) ?? null, directory }
const identity = simulatedIdentity(people)
const isSetupRequired = process.argv.includes("--setup")
const { authenticate, exchanges, handlers } = createFixtureSignIn({ identity, isSetupRequired })
const options = { log, authenticate, exchanges: { operations: AUTH_EXCHANGES, handlers: exchanges }, publicOrigin: identity.publicOrigin, document: openApi, mode: ExecutionMode.Fixture }
const api = createApi(API_OPERATIONS, withSettingsOverview({ ...workspace, ...handlers }), options)
const server = Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT ?? 3000), fetch: api.fetch })
log("serving_fixtures", { url: `${server.url}api/session`, ...(isSetupRequired && { setupCode: FIXTURE_CODE }) })
