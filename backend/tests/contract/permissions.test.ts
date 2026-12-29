import { describe, expect, test } from "bun:test"
import { API_OPERATIONS, HttpMethod, isAllowed, PERMISSIONS } from "@beliefloop/contracts/http"

// Who may call what, written out. A new operation fails here until somebody has decided about it.
const DECIDED: Record<string, "member" | "admin"> = {
  "GET /api/session": "member",
  "GET /api/capabilities": "member",
  "GET /api/findings": "member",
  "GET /api/findings/counts": "member",
  "PUT /api/findings/read": "member",
  "GET /api/tickets/:ticketId": "member",
  "POST /api/tickets/:ticketId/comments": "member",
  "POST /api/tickets/:ticketId/resolution": "member",
  "POST /api/tickets/:ticketId/resolution/retry": "member",
  "GET /api/members": "member",
  "GET /api/me": "member",
  "PATCH /api/me": "member",
  "PATCH /api/members/:memberId": "admin",
  "GET /api/members/search": "member",
  "GET /api/provenance": "member",
  "GET /api/members/:memberId": "member",
  "GET /api/workspace": "member",
  "PATCH /api/workspace": "admin",
  "POST /api/workspace/reset": "admin",
  "GET /api/groups": "member",
  "GET /api/groups/:groupId": "member",
  "POST /api/groups": "admin",
  "PATCH /api/groups/:groupId": "admin",
  "DELETE /api/groups/:groupId": "admin",
  "PUT /api/groups/:groupId/members/:memberId": "admin",
  "DELETE /api/groups/:groupId/members/:memberId": "admin",
  "GET /api/me/notifications": "member",
  "GET /api/me/notifications/counts": "member",
  "PUT /api/me/notifications/:notificationId/read": "member",
  "PUT /api/me/notifications/read": "member",
  "GET /api/me/notification-preferences": "member",
  "PATCH /api/me/notification-preferences": "member",
  "GET /api/me/preferences": "member",
  "PATCH /api/me/preferences": "member",
  "GET /api/me/filters": "member",
  "POST /api/me/filters": "member",
  "PATCH /api/me/filters/:filterId": "member",
  "DELETE /api/me/filters/:filterId": "member",
  "GET /api/me/sessions": "member",
  "DELETE /api/me/sessions/:sessionId": "member",
  "POST /api/me/sessions/end-others": "member",
  "GET /api/me/sign-ins": "member",
  "GET /api/setup": "member",
  "GET /api/setup/readiness": "member",
  "POST /api/setup/completion": "admin",
  "GET /api/me/onboarding": "member",
  "POST /api/me/onboarding/acknowledgement": "member",
  "GET /api/status": "member",
  "GET /api/settings": "admin",
  "GET /api/settings/changes": "admin",
  "GET /api/settings/audit-events": "admin",
  "GET /api/runtime": "admin",
  "GET /api/runtime/tasks": "admin",
  "GET /api/runtime/tasks/:taskId": "admin",
  "GET /api/runtime/diagnostics": "admin",
  "POST /api/runtime/paid-calls/pause": "admin",
  "POST /api/runtime/paid-calls/resume": "admin",
  "POST /api/runtime/work": "admin",
  "GET /api/settings/runtime": "admin",
  "PUT /api/settings/runtime": "admin",
  "POST /api/settings/runtime/reset": "admin",
  "GET /api/settings/sign-in": "admin",
  "PUT /api/settings/sign-in/prepared": "admin",
  "POST /api/settings/sign-in/prepared/discard": "admin",
  "POST /api/settings/sign-in/test": "admin",
  "GET /api/settings/github": "admin",
  "PATCH /api/settings/github": "admin",
  "POST /api/settings/github/test": "admin",
  "POST /api/settings/github/reset": "admin",
  "GET /api/settings/github/connection": "admin",
  "GET /api/settings/github/repositories": "admin",
  "GET /api/settings/github/repositories/:owner/:name": "admin",
  "GET /api/settings/models": "admin",
  "PATCH /api/settings/models": "admin",
  "PUT /api/settings/models/providers/:provider/credential": "admin",
  "POST /api/settings/models/providers/:provider/test": "admin",
  "POST /api/settings/models/reset": "admin",
  "GET /api/settings/models/providers/:provider/models": "admin",
  "GET /api/settings/models/prices": "admin",
  "PATCH /api/settings/models/prices": "admin",
  "GET /api/settings/models/usage": "admin",
  "GET /api/beliefs": "member",
  "GET /api/beliefs/:beliefId": "member",
  "GET /api/sources/:sourceId": "member",
  "GET /api/sources/:sourceId/fragment": "member",
  "GET /api/judgments": "member",
  "GET /api/judgments/:operationId": "member",
  "GET /api/tickets/:ticketId/trace": "member",
  "GET /api/activity": "member",
  "GET /api/search": "member",
  "GET /api/topics": "member",
  "GET /api/topics/:topicId": "member",
  "PUT /api/topics/:topicId/pin": "member",
  "GET /api/integrations/capabilities": "member",
  "GET /api/integrations/github/repositories": "member",
  "POST /api/integrations/github/repositories": "admin",
  "GET /api/integrations/github/repositories/:owner/:name": "member",
  "PATCH /api/integrations/github/repositories/:owner/:name": "admin",
  "POST /api/integrations/github/repositories/:owner/:name/access": "admin",
  "POST /api/integrations/github/repositories/:owner/:name/archive": "admin",
  "POST /api/integrations/github/repositories/:owner/:name/restore": "admin",
  "POST /api/integrations/github/repositories/:owner/:name/sync": "admin",
  "POST /api/integrations/github/repositories/:owner/:name/backfill": "admin",
  "GET /api/integrations/github/repositories/:owner/:name/syncs": "member",
  "GET /api/integrations/github/repositories/:owner/:name/pull-requests": "member",
  "GET /api/integrations/github/repositories/:owner/:name/pull-requests/:number": "member",
  "POST /api/integrations/github/repositories/:owner/:name/pull-requests/:number/retry": "admin",
  "POST /api/integrations/github/pull-requests": "admin",
  "POST /api/integrations/materials/read": "member",
  "GET /api/integrations/progress": "member",
  "GET /api/documents": "member",
  "POST /api/documents/preview": "admin",
  "POST /api/documents": "admin",
  "GET /api/documents/:document/comparison": "member",
  "GET /api/documents/:document": "member",
  "PATCH /api/documents/:document": "admin",
  "POST /api/documents/:document/versions": "admin",
  "GET /api/documents/:document/versions/:version": "member",
  "POST /api/documents/:document/versions/:version/retry": "admin",
  "GET /api/beliefs/:beliefId/graph": "member",
  "GET /api/beliefs/:beliefId/replacements": "member",
  "GET /api/beliefs/:beliefId/impact": "member",
  "GET /api/tickets/:ticketId/graph": "member",
  "GET /api/analytics/overview": "member",
  "GET /api/analytics/tickets": "member",
  "GET /api/analytics/beliefs": "member",
  "GET /api/analytics/sources": "member",
  "GET /api/analytics/topics": "member",
  "GET /api/analytics/runs": "member",
  "GET /api/analytics/usage": "member",
  "GET /api/discovery": "member",
  "GET /api/discovery/suggestions": "member",
  "GET /api/discovery/related/:key": "member",
  "GET /api/me/next-steps": "member",
  "GET /api/guides/documents": "member",
  "GET /api/me/assistant/conversations": "member",
  "POST /api/me/assistant/conversations": "member",
  "GET /api/me/assistant/conversations/:conversationId": "member",
  "DELETE /api/me/assistant/conversations/:conversationId": "member",
  "POST /api/me/assistant/conversations/:conversationId/messages": "member",
  "POST /api/me/assistant/conversations/:conversationId/messages/:messageId/stop": "member",
}
const ROUTES = Object.values(API_OPERATIONS).map(({ method, path, access }) => ({ route: `${method} ${path}`, method, path: path as string, access }))
// Its request does not fit into an address. It stores nothing, which `selected-intake.test.ts` proves over the whole database,
// and it decides by the kind of material what a member may read.
const READS_BY_POST = "POST /api/integrations/materials/read"
const writes = ROUTES.filter(({ method, route }) => method !== HttpMethod.Get && route !== READS_BY_POST)

describe("permissions", () => {
  test("every operation has the access that was decided for it", () => {
    expect(Object.fromEntries(ROUTES.map(({ route, access }) => [route, access]))).toEqual(DECIDED)
  })

  test("a member reads everything but the administration, and an Admin may do whatever a member may", () => {
    const isAdministration = (path: string) => /^\/api\/(settings|runtime)\b/.test(path)
    expect(ROUTES.filter(({ method, access, path }) => method === HttpMethod.Get && access !== "member" && !isAdministration(path))).toEqual([])
    for (const access of ["member", "admin"] as const) {
      expect(isAllowed({ role: "admin" }, access)).toBe(true)
      expect(isAllowed({ role: "member" }, access)).toBe(access === "member")
    }
    expect(PERMISSIONS).toEqual({ member: ["participate"], admin: ["participate", "manage_workspace", "manage_sources", "manage_members"] })
  })

  test("every write to a source, to the shared setup, to the settings or to another account needs an Admin", () => {
    const administers = ({ path }: { path: string }) => /^\/api\/(integrations|documents|setup|members|groups|workspace|settings|runtime)\b/.test(path)
    expect(writes.filter(route => administers(route) !== (route.access === "admin"))).toEqual([])
  })

  // Tickets come from a reviewed judgment alone, and Beliefs from Lifecycle.
  test("nobody can create a Ticket or change a Belief, a Source or a judgment", () => {
    const personal = ({ path }: { path: string }) => /^\/api\/me\b/.test(path)
    const shared = writes.filter(route => route.access === "member" && !personal(route)).map(({ route }) => route)
    expect(shared.sort()).toEqual([
      "POST /api/tickets/:ticketId/comments",
      "POST /api/tickets/:ticketId/resolution",
      "POST /api/tickets/:ticketId/resolution/retry",
      "PUT /api/findings/read",
      "PUT /api/topics/:topicId/pin",
    ])
    expect(writes.filter(({ path, access }) => access === "admin" && /^\/api\/(tickets|findings|beliefs|judgments|sources|topics)\b/.test(path))).toEqual([])
  })

  test("no body or query of any operation names who acts", () => {
    const names = Object.values(API_OPERATIONS).flatMap(({ body, query }) => [...Object.keys(query.shape), ...("shape" in body ? Object.keys(body.shape) : [])])
    expect(names.length).toBeGreaterThan(20)
    expect(names.filter(name => /member|viewer|person|actor|author|speaker|resolver|user/i.test(name))).toEqual([])
  })
})
