import { afterAll, beforeEach, expect, test } from "bun:test"
import { createModelDirectory, createProviderRegistry, PROVIDERS } from "../../../src/infrastructure/models"
import { mockProvider } from "../../mock-provider"
import { OPENROUTER_MODELS } from "../../openrouter-models"

// SIMULATED OpenRouter and another provider on localhost.
let seen: string[] = []
let keyAnswer: () => Response
let listAnswer: () => Response
const server = Bun.serve({
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url)
    seen.push(`${pathname} ${request.headers.get("authorization")}`)
    return pathname.endsWith("/key") ? keyAnswer() : listAnswer()
  },
})
afterAll(() => server.stop(true))
const remaining = (limit_remaining: number | null) => () => Response.json({ data: { limit_remaining } })
let now = 0
beforeEach(() => {
  ;[seen, now, keyAnswer, listAnswer] = [[], 0, remaining(null), () => Response.json({ data: OPENROUTER_MODELS })]
})
const directory = () => createModelDirectory(PROVIDERS, { timeLimitMs: 500, now: () => now })
const at = (adapter = "openrouter", apiKey: string | null = "sk-one", path = "") => ({ adapter, baseUrl: `${server.url.origin}${path}`, apiKey })

test("the key is looked at first, and a refused one is asked nothing more", async () => {
  expect(await directory().check(at())).toMatchObject({ outcome: "listed", isKeyValid: true })
  expect(seen).toEqual(["/key Bearer sk-one", "/models/user Bearer sk-one"])
  seen = []
  keyAnswer = () => new Response(null, { status: 401 })
  expect(await directory().check(at())).toMatchObject({ outcome: "refused", isKeyValid: false, models: null })
  expect(seen).toEqual(["/key Bearer sk-one"])
})

test.each([
  [0, "no_credit"],
  [-0.5, "no_credit"],
  [0.01, "listed"],
  [null, "listed"],
])("a key with %p left to spend is told as %s, and it is valid", async (limit, outcome) => {
  keyAnswer = remaining(limit)
  expect(await directory().check(at())).toMatchObject({ outcome, isKeyValid: true, models: expect.any(Array) })
})

test("the list of the account may be refused although the key is fine, and the public one never takes its place", async () => {
  listAnswer = () => new Response(null, { status: 403 })
  expect(await directory().check(at())).toMatchObject({ outcome: "refused", isKeyValid: true, models: null })
  expect(seen.every(path => !path.startsWith("/models "))).toBe(true)
})

test.each([
  [400, "no_list"],
  [401, "refused"],
  [402, "no_credit"],
  [403, "refused"],
  [404, "no_list"],
  [408, "unavailable"],
  [429, "rate_limited"],
  [502, "unavailable"],
])("an answer %i to the question for models means %s", async (status, outcome) => {
  listAnswer = () => Response.json({ error: { code: status, message: "kestrel" } }, { status })
  const answer = await directory().list(at("openai-compatible"))
  expect(answer).toMatchObject({ outcome, httpStatus: status, models: null })
  expect(JSON.stringify(answer)).not.toContain("kestrel")
})

test("a list is kept for its address and key only, for five minutes, and a failure never is", async () => {
  const one = directory()
  const count = async (endpoint = at(), isFresh = false) => {
    seen = []
    await one.list(endpoint, isFresh)
    return seen.length
  }
  expect([await count(), await count(), await count(at(), true)]).toEqual([1, 0, 1])
  expect([await count(at("openrouter", "sk-two")), await count(at("openrouter", "sk-one", "/eu")), await count(at("openai"))]).toEqual([1, 1, 1])
  now += 5 * 60_000 - 1
  expect(await count()).toBe(0)
  now += 1
  listAnswer = () => new Response(null, { status: 500 })
  expect([await count(), await count()]).toEqual([1, 1])
  // Another process, or this one after a restart, begins without any.
  expect((await directory().list(at())).models).toBeNull()
})

test("no more than twenty lists are kept", async () => {
  const one = directory()
  for (let index = 0; index <= 20; index++) await one.list(at("openrouter", `sk-${index}`))
  seen = []
  await one.list(at("openrouter", "sk-20"))
  await one.list(at("openrouter", "sk-0"))
  expect(seen).toEqual(["/models/user Bearer sk-0"])
})

test("without a key nothing pretends to be one, and a provider that needs it is not asked", async () => {
  expect(await directory().list(at("self-hosted", null))).toMatchObject({ outcome: "listed", isKeyValid: null })
  expect(seen).toEqual(["/models null"])
  expect(await directory().describe(at("openrouter", null), "qwen/qwen3.5-flash")).toBeNull()
  expect(seen).toHaveLength(1)
})

test("a provider whose vendor documents no list is not asked for one", async () => {
  expect(await directory().check(at("qwen"))).toMatchObject({ outcome: "no_list", httpStatus: null })
  expect(seen).toEqual([])
})

test("one model is described from the list, also one that writes no text, which the list leaves out", async () => {
  const one = directory()
  expect(await one.describe(at(), "openai/gpt-6-luna")).toMatchObject({ maxOutputTokens: 128_000, price: { input: 0.1, cachedInput: 0.01, output: 0.5 } })
  expect(await one.describe(at(), "example/painter")).toMatchObject({ outputModalities: ["image"] })
  expect((await one.list(at())).models?.map(({ id }) => id)).not.toContain("example/painter")
  expect(await one.describe(at(), "nobody/nothing")).toBeNull()
  expect(seen).toHaveLength(1)
})

test.each([["no list", { models: [] }], ["an error in a successful answer", { error: { code: 502, message: "kestrel" } }], ["text", "hello"]])("%s is no list", async (_, body) => {
  listAnswer = () => Response.json(body)
  expect(await directory().list(at())).toMatchObject({ outcome: "no_list", httpStatus: 200, models: null })
})

test("a provider can send its key in a way of its own, and then no bearer token goes out", async () => {
  let received = new Headers()
  await using vendor = Bun.serve({
    port: 0,
    fetch({ headers }) {
      received = headers
      return headers.get("x-api-key") === "sk-own" ? Response.json([{ id: "own-model" }]) : new Response(null, { status: 401 })
    },
  })
  const models = { ...PROVIDERS.get("openrouter")!.models!, path: "/models", read: (body: unknown) => PROVIDERS.get("openrouter")!.models!.read({ data: body }) }
  const provider = { ...mockProvider().provider, models, headersWith: (apiKey: string) => ({ "x-api-key": apiKey, "x-version": "2" }) }
  const own = createModelDirectory(createProviderRegistry([provider]))
  expect(await own.check({ adapter: "mock", baseUrl: vendor.url.origin, apiKey: "sk-own" })).toMatchObject({ outcome: "listed", isKeyValid: true, models: [{ id: "own-model" }] })
  expect([received.get("x-version"), received.get("authorization")]).toEqual(["2", null])
  expect(await own.check({ adapter: "mock", baseUrl: vendor.url.origin, apiKey: "sk-other" })).toMatchObject({ outcome: "refused", isKeyValid: false })
})
