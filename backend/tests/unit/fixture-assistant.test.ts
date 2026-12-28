import { expect, test } from "bun:test"
import { API_OPERATIONS, type AssistantEvent, type Conversation, MODE_HEADER, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { createApi } from "../../src/http/api"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { exampleApi } from "../identity"
import { eventsIn } from "../requests"

const PATH = "/api/me/assistant/conversations"

// A real server, because only that shows when the events arrive.
async function serving(work: (call: (method: string, path: string, body?: object, member?: string) => Promise<Response>) => Promise<void>) {
  const api = createApi(API_OPERATIONS, createFixtureWorkspace({ answerStepMs: 20 }), { ...exampleApi(), log: () => undefined, mode: "fixture" })
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: api.fetch })
  try {
    await work((method, path, body, member = "alex") =>
      fetch(new URL(path, server.url), { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) }),
    )
  } finally {
    await server.stop(true)
  }
}
const read = async (response: Response) => eventsIn(await response.text()) as AssistantEvent[]
const typesOf = (events: AssistantEvent[]) => events.map(({ type }) => type)

test("the fixture server streams the answer of the example piece by piece and keeps it", () =>
  serving(async call => {
    const { conversation } = (await (await call("POST", PATH, {})).json()) as Conversation
    const own = `${PATH}/${conversation.id}`
    const response = await call("POST", `${own}/messages`, { text: "How large may an upload be?" })
    expect(response.headers.get("Content-Type")).toStartWith("text/event-stream")
    const pieces: string[] = []
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    for (let next = await reader.read(); !next.done; next = await reader.read()) pieces.push(next.value)
    expect(pieces.length).toBeGreaterThan(3)
    const events = eventsIn(pieces.join("")) as AssistantEvent[]
    expect(typesOf(events)).toEqual(typesOf(EXAMPLES.askAssistant.response as AssistantEvent[]))

    const stored = (await (await call("GET", own)).json()) as Conversation
    expect(stored.conversation).toMatchObject({ firstQuestion: "How large may an upload be?", messageCount: 2, isAnswering: false })
    expect(stored.messages[1]).toEqual((events.at(-1) as Extract<AssistantEvent, { type: "completed" }>).answer)
  }))

test("an answer can be stopped, it can fail, and a second question waits for its end", () =>
  serving(async call => {
    const own = `${PATH}/conversation-1`
    const stopped = await call("POST", `${own}/messages`, { text: "What now?" })
    expect((await call("POST", `${own}/messages`, { text: "And now?" })).status).toBe(409)
    const { messages } = (await (await call("GET", own)).json()) as Conversation
    const running = messages.at(-1)!
    expect(running).toMatchObject({ role: "assistant", state: "running" })
    const stop = await call("POST", `${own}/messages/${running.id}/stop`, {})
    expect(await stop.json()).toMatchObject({ id: running.id, state: "interrupted" })
    expect((await read(stopped)).at(-1)).toMatchObject({ type: "interrupted", answer: { id: running.id } })
    expect(await (await call("POST", `${own}/messages/${running.id}/stop`, {})).json()).toMatchObject({ state: "interrupted" })

    const failed = await read(await call("POST", `${own}/messages`, { text: "Please #fail" }))
    expect(typesOf(failed)).toEqual(["started", "citation", "delta", "failed"])
    const after = (await (await call("GET", own)).json()) as Conversation
    expect(after.messages.at(-1)).toMatchObject({ state: "failed", text: expect.stringContaining("50 MB") })
  }))

test("a client that leaves does not stop the answer", () =>
  serving(async call => {
    const own = `${PATH}/conversation-1`
    const response = await call("POST", `${own}/messages`, { text: "What now?" })
    await response.body!.cancel()
    let stored: Conversation
    do {
      await Bun.sleep(20)
      stored = (await (await call("GET", own)).json()) as Conversation
    } while (stored.conversation.isAnswering)
    expect(stored.messages.at(-1)).toMatchObject({ state: "completed", citations: [{ number: 1 }, { number: 2 }, { number: 3 }] })
  }))

test("a conversation is there for its member alone, and it is gone after its deletion", () =>
  serving(async call => {
    const own = `${PATH}/conversation-1`
    expect(await (await call("GET", PATH, undefined, "robin")).json()).toMatchObject({ items: [], total: 0 })
    for (const [method, path, body] of [["GET", own], ["DELETE", own, {}], ["POST", `${own}/messages`, { text: "Hm?" }], ["POST", `${own}/messages/message-2/stop`, {}]] as const) {
      expect([path, (await call(method, path, body, "robin")).status]).toEqual([path, 404])
    }
    expect(await (await call("DELETE", own, {})).json()).toEqual({ deleted: "conversation-1" })
    expect((await call("GET", own)).status).toBe(404)
  }))

// Nobody calls this. It tells `bun test --changed` what the process below depends on.
export const spawned = () => import("../../scripts/serve-fixtures")

test("the script that serves the fixtures answers what is still planned and says that it is invented", async () => {
  const server = Bun.spawn(["bun", "scripts/serve-fixtures.ts"], { cwd: `${import.meta.dir}/../..`, env: { ...process.env, PORT: "0" }, stdout: "pipe", stderr: "inherit" })
  try {
    let log = ""
    for await (const text of server.stdout.pipeThrough(new TextDecoderStream())) if ((log += text).includes("api/session")) break
    const [origin] = /http:\/\/127\.0\.0\.1:\d+/.exec(log)!
    const response = await fetch(`${origin}${PATH}/conversation-1/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"text":"#fail"}' })
    expect([response.status, response.headers.get(MODE_HEADER)]).toEqual([200, "fixture"])
    expect(typesOf(await read(response)).at(-1)).toBe("failed")
  } finally {
    server.kill()
  }
})
