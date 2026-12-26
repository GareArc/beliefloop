import { API_OPERATIONS } from "../contracts/http"
import { EXAMPLES } from "../contracts/http/examples"
import openApi from "../openapi/openapi.json"
import { createApi } from "../src/http/api"
import { createFixtureWorkspace } from "../src/http/fixture-workspace"
import { logToConsole as log } from "../src/shared/log"

// Serves the examples of the HTTP contract, for work on screens without a database or a model. Everything is invented,
// and `GET /api/session` says so. Read state, comments, resolutions and pins are kept until it stops.
const members = EXAMPLES.listMembers.response.members
const api = createApi(API_OPERATIONS, createFixtureWorkspace(), { log, memberOf: id => (id === null ? members[0]! : (members.find(member => member.id === id) ?? null)), document: openApi })
const server = Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT ?? 3000), fetch: api.fetch })
log("serving_fixtures", { url: `${server.url}api/session` })
