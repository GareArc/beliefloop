import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { AnswerKind, ApiError, ApiErrorCode, HttpMethod, operation, StreamFailed } from "@beliefloop/contracts/http"
import document from "@beliefloop/api/openapi.json"
import { createApi } from "../../src/http/api"
import { exampleApi } from "../identity"
import { eventsIn } from "../requests"

// An operation that answers with events, on one of this test.
const Event = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("delta"), text: z.string() }), z.strictObject({ type: z.literal("completed") }), StreamFailed])
type Event = z.infer<typeof Event>
const OPERATIONS = {
  tell: operation({ method: HttpMethod.Post, path: "/api/tell", summary: "Tells", answers: AnswerKind.Events, errors: [ApiErrorCode.Conflict], body: z.strictObject({ about: z.string() }), response: Event }),
}
const logged: unknown[][] = []
const tell = (handler: () => Promise<AsyncIterable<Event>>, body: object = { about: "x" }) =>
  createApi(OPERATIONS, { tell: handler }, { ...exampleApi(), log: (...entry) => void logged.push(entry) }).request("/api/tell", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })
const events = (...all: (Event | Error)[]) => async () =>
  (async function* () {
    for (const event of all) {
      if (event instanceof Error) throw event
      yield event
    }
  })()
const DELTA: Event = { type: "delta", text: "one\n\ntwo" }
const DONE: Event = { type: "completed" }

describe("an answer in events", () => {
  test("arrives as `text/event-stream`, and nothing comes after the last event", async () => {
    const response = await tell(events(DELTA, DONE, DELTA))
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toMatchObject({ "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" })
    expect(eventsIn(await response.text())).toEqual([DELTA, DONE])
  })

  test("what is refused before the first event is ordinary JSON with its status", async () => {
    const refused = await tell(() => Promise.reject(new ApiError(ApiErrorCode.Conflict, "Busy")))
    expect([refused.status, await refused.json()]).toEqual([409, { error: { code: "conflict", message: "Busy", retryable: false } }])
    expect((await tell(events(DONE), {})).status).toBe(400)
  })

  test("a failure after that is the last event, and it hides what the server knows", async () => {
    const said = await tell(events(DELTA, new ApiError(ApiErrorCode.Conflict, "Busy")))
    expect(eventsIn(await said.text())).toEqual([DELTA, { type: "failed", error: { code: "conflict", message: "Busy", retryable: false } }])
    const secret = await (await tell(events(DELTA, new Error("password=hunter2")))).text()
    expect(eventsIn(secret).at(-1)).toMatchObject({ type: "failed", error: { code: "internal" } })
    expect(secret).not.toContain("hunter2")
    expect(JSON.stringify(logged)).not.toContain("hunter2")
  })

  test("an event that breaks the contract is not sent, and one that ends without a last event has failed", async () => {
    for (const handler of [events({ type: "delta" } as never, DONE), events(DELTA), events()]) {
      expect(eventsIn(await (await tell(handler)).text()).at(-1)).toMatchObject({ type: "failed", error: { code: "internal" } })
    }
  })

  test("a client that leaves ends the iteration", async () => {
    let hasLeft = false
    const response = await tell(async () =>
      (async function* () {
        try {
          while (true) yield DELTA
        } finally {
          hasLeft = true
        }
      })(),
    )
    const reader = response.body!.getReader()
    await reader.read()
    await reader.cancel()
    await Bun.sleep(0)
    expect(hasLeft).toBe(true)
  })

  test("a silence is filled with comments, so that no connection is given up", async () => {
    const response = await tell(async () =>
      (async function* () {
        await Bun.sleep(5200)
        yield DONE
      })(),
    )
    const text = await response.text()
    expect(text).toStartWith(": keep-alive\n\n")
    expect(eventsIn(text)).toEqual([DONE])
  }, 10_000)

  test("the OpenAPI document has the schema of an event, and the refusals stay JSON", () => {
    const { responses } = document.paths["/api/me/assistant/conversations/{conversationId}/messages"].post
    expect(Object.keys(responses[200].content)).toEqual(["text/event-stream"])
    expect(responses[200].content["text/event-stream"].schema).toEqual({ $ref: "#/components/schemas/AssistantEvent" })
    expect(document.components.schemas.AssistantEvent.oneOf).toHaveLength(6)
    expect(document.components.responses.Error_not_found.content).toHaveProperty("application/json")
  })
})
