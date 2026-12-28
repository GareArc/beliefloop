import { afterAll, expect, test } from "bun:test"
import { createModelDirectory, PROVIDERS } from "../../../src/infrastructure/models"

// SIMULATED provider on localhost. What a path answers is what the test needs.
const seen: string[] = []
const list = (...ids: string[]) => Response.json({ data: ids.map(id => ({ id })) })
const ANSWERS: Record<string, () => Response | Promise<Response>> = {
  "/list/models": () => list("large", "small"),
  "/moved/models": () => new Response(null, { status: 307, headers: { Location: "/list/models" } }),
  "/page/models": () => new Response("<html>Welcome</html>"),
  "/huge/models": () => new Response(`{"data":[],"more":"${"x".repeat(5 * 1024 * 1024)}"}`),
  "/slow/models": async () => {
    await Bun.sleep(2_000)
    return list()
  },
  // Its head comes at once and its body never ends.
  "/endless/models": () => new Response(new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode("{")) })),
}
const server = Bun.serve({
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url)
    seen.push(`${request.method} ${pathname}`)
    return ANSWERS[pathname]!()
  },
})
afterAll(() => server.stop(true))
const at = (path: string) => ({ adapter: "openai-compatible", baseUrl: `${server.url.origin}${path}`, apiKey: "sk-simulated" })
const checker = createModelDirectory(PROVIDERS, { timeLimitMs: 200 })

test("a list says which models it names", async () => {
  const { outcome, httpStatus, models } = await checker.check(at("/list/"))
  expect([outcome, httpStatus, models?.map(({ id }) => id)]).toEqual(["listed", 200, ["large", "small"]])
})

test("a redirect is told and never followed", async () => {
  seen.length = 0
  expect(await checker.check(at("/moved"))).toMatchObject({ outcome: "moved", httpStatus: 307 })
  expect(seen).toEqual(["GET /moved/models"])
})

test.each([
  ["/page", "no_list", 200],
  ["/huge", "no_list", 200],
  ["/slow", "unavailable", null],
  ["/endless", "unavailable", null],
])("%s ends in time as %s", async (path, outcome, httpStatus) => {
  const started = performance.now()
  const checked = await checker.check(at(path))
  expect(checked).toMatchObject({ outcome, httpStatus })
  expect(checked.models).toBeNull()
  expect(performance.now() - started).toBeLessThan(1_500)
})

test("an endpoint that nobody serves and a key that no header can carry are told, not thrown", async () => {
  expect(await checker.check({ ...at(""), baseUrl: "http://127.0.0.1:1", apiKey: "sk-simulated" })).toMatchObject({ outcome: "unavailable" })
  expect(await checker.check({ ...at("/list"), apiKey: "two\nlines" })).toMatchObject({ outcome: "unavailable" })
})
