import { describe, expect, test } from "bun:test"
import { API_OPERATIONS, ApiError, ApiErrorCode, EVIDENCE_OPERATIONS, ImplementationStatus, MEMBER_OPERATIONS, NOTIFICATION_OPERATIONS, NotificationKind, Preferences, SavedQuery, TOPIC_OPERATIONS, WORKSPACE_OPERATIONS } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { NoticeKind } from "../../src/modules/notifications"
import { exampleApi, principalOf } from "../identity"

const PUBLIC = "https://beliefloop.example.com"
type Name = keyof typeof NOTIFICATION_OPERATIONS
const NAMES = Object.keys(NOTIFICATION_OPERATIONS) as Name[]
const isPlanned = (name: Name) => NOTIFICATION_OPERATIONS[name].status === ImplementationStatus.Planned

// A live server that was even given answers for the planned operations.
const serve = (isSignedIn = true) =>
  createApi(API_OPERATIONS, fixtureHandlers, {
    ...exampleApi(),
    log: () => undefined,
    publicOrigin: PUBLIC,
    async authenticate() {
      if (!isSignedIn) throw new ApiError(ApiErrorCode.Unauthenticated, "Sign in")
      return principalOf("robin")
    },
  })

function requestOf(name: Name, { origin = PUBLIC, wrong = false } = {}): Request {
  const { params = {}, query = {}, body } = EXAMPLES[name] as { params?: Record<string, string>; query?: Record<string, string>; body?: object }
  const { method, path } = NOTIFICATION_OPERATIONS[name]
  const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, value), path as string)
  const isRead = method === "GET"
  const search = new URLSearchParams({ ...query, ...(isRead && wrong && { memberId: "alex" }) })
  return new Request(`http://local${url}?${search}`, { method, headers: { "Content-Type": "application/json", Origin: origin }, ...(!isRead && { body: JSON.stringify({ ...body, ...(wrong && { memberId: "alex" }) }) }) })
}
const outcomeOf = async (response: Response | Promise<Response>) => {
  const { status, headers } = await response
  return [status, headers.get("X-Execution-Mode")]
}

describe("the personal operations", () => {
  test("the inbox is built, for every member", () => {
    const inbox = NAMES.filter(name => /Notification/.test(name))
    expect(inbox).toHaveLength(6)
    expect(inbox.filter(isPlanned)).toEqual([])
    expect(new Set(NAMES.map(name => NOTIFICATION_OPERATIONS[name].access))).toEqual(new Set(["member"]))
    expect<string[]>(Object.values(NoticeKind)).toEqual(Object.values(NotificationKind))
  })

  test.each(NAMES)("%s: a live server checks the session, the origin and the input first, and says what is pending", async name => {
    expect(await outcomeOf(serve(false).fetch(requestOf(name)))).toEqual([401, "live"])
    // Nobody can name the member whom it is about.
    expect(await outcomeOf(serve().fetch(requestOf(name, { wrong: true })))).toEqual([400, "live"])
    if (NOTIFICATION_OPERATIONS[name].method !== "GET") expect(await outcomeOf(serve().fetch(requestOf(name, { origin: "https://evil.example.com" })))).toEqual([403, "live"])
    const response = await serve().fetch(requestOf(name))
    if (!isPlanned(name)) return expect(response.status).toBe(200)
    expect([response.status, await response.json()]).toEqual([501, { error: { code: "not_implemented", message: "Feature pending", retryable: false } }])
  })

  test("a preference is a language tag, an IANA name or null for the browser", () => {
    for (const timeZone of ["Europe/Berlin", "Asia/Shanghai", "UTC", null]) expect(Preferences.safeParse({ language: "zh-CN", timeZone }).success).toBe(true)
    for (const timeZone of ["+01:00", "Berlin", "", " Europe/Berlin"]) expect(Preferences.safeParse({ language: null, timeZone }).success).toBe(false)
    for (const language of ["", "e", "english please"]) expect(Preferences.safeParse({ language, timeZone: null }).success).toBe(false)
  })
})

describe("a saved filter", () => {
  const LISTS = {
    findings: WORKSPACE_OPERATIONS.listFindings,
    beliefs: EVIDENCE_OPERATIONS.listBeliefs,
    judgments: EVIDENCE_OPERATIONS.listJudgments,
    activity: EVIDENCE_OPERATIONS.listActivity,
    topics: TOPIC_OPERATIONS.listTopics,
    members: MEMBER_OPERATIONS.searchMembers,
  }

  test("holds exactly the filters of its list and no page", () => {
    const saved = Object.fromEntries(SavedQuery.options.map(({ shape }) => [shape.list.value, Object.keys(shape.filters.shape)]))
    const taken = Object.entries(LISTS).map(([list, { query }]) => [list, Object.keys(query.shape).filter(name => name !== "limit" && name !== "offset")])
    expect(saved).toEqual(Object.fromEntries(taken))
  })

  test("comes back as it was saved, and its list takes it as a query", () => {
    const query = { list: "findings", filters: { text: "upload", unread: "true", untagged: "false", from: "2026-12-20T00:00:00.000Z", sort: "oldest" } }
    const saved = SavedQuery.parse(query)
    expect<unknown>(saved).toEqual(query)
    // A second time, as the answer of the server is checked again by a client.
    expect(SavedQuery.parse(saved)).toEqual(saved)
    expect(LISTS.findings.query.parse(saved.filters)).toMatchObject({ unread: true, untagged: false, sort: "oldest", limit: 50 })
    expect(SavedQuery.parse({ list: "findings", filters: {} }).filters).toEqual({})
    const numbered = { list: "beliefs", filters: { repository: "acme/gateway", number: 412 } }
    expect<unknown>(SavedQuery.parse(numbered)).toEqual(numbered)
  })

  test("refuses the filters of another list, a page and a value that the list refuses", () => {
    for (const [list, filters] of [["beliefs", { unread: "true" }], ["findings", { limit: "10" }], ["findings", { status: "closed" }], ["findings", { unread: true }], ["repositories", {}]] as const) {
      expect([list, SavedQuery.safeParse({ list, filters }).success]).toEqual([list, false])
    }
  })
})
