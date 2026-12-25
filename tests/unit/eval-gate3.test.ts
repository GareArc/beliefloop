import { afterEach, describe, expect, test } from "bun:test"
import { DEFAULT_SETTINGS } from "../../src/composition"
import { loadExpectations } from "../../evals/expectations"
import { invalidIn, withoutInvalid } from "../../scripts/eval-gate3-aborted"
import { type Forwarder, startForwarder } from "../../scripts/eval-gate3-forwarder"
import { changedSettings, chooseAmong, settingsFor, type StateRecord } from "../../scripts/eval-gate3-run"
import { scoreRepetition } from "../../scripts/eval-gate3-score"

describe("the settings of the evaluation", () => {
  test("differ from the defaults in the quiet window only", () => {
    const standard = DEFAULT_SETTINGS.candidates.quietMs
    expect(changedSettings(settingsFor(60_000))).toEqual({ "candidates.quietMs": { default: standard, used: 60_000 } })
    expect(changedSettings(DEFAULT_SETTINGS)).toEqual({})
  })
})

describe("the Ticket to resolve", () => {
  const belief = (id: string, premises: string[] = []) =>
    ({ id, revision: 1, basis: { source_refs: [], premise_refs: premises.map(belief_id => ({ belief_id, revision: 1 })) } }) as never
  const commits = [
    { commit: { operation_id: "first" }, revisions: [belief("rule")] },
    { commit: { operation_id: "second" }, revisions: [belief("change")] },
    { commit: { operation_id: "judgment" }, revisions: [belief("inferred", ["rule", "change"])] },
  ] as never
  const admissions = { A: { operationId: "first" }, B: { operationId: "second" } } as never
  const ticket = (id: string, premises: string[], delivery = "board", publishedAt = "2026-01-01T00:00:00Z") =>
    ({ id, delivery, publishedAt, target: { belief_id: premises[0], revision: 1 }, basis: { premise_refs: premises.map(belief_id => ({ belief_id, revision: 1 })) } }) as never

  test("is the one on the most captures, also through what was inferred", () => {
    const chosen = chooseAmong([ticket("one", ["change"], "notify"), ticket("both", ["inferred"])], commits, admissions)
    expect(chosen).toMatchObject({ ticket: { id: "both" }, captures: ["A", "B"] })
  })

  test("otherwise notifies, and then is the oldest", () => {
    const late = "2026-01-02T00:00:00Z"
    expect(chooseAmong([ticket("board", ["rule"]), ticket("notify", ["change"], "notify", late)], commits, admissions)?.ticket.id).toBe("notify")
    expect(chooseAmong([ticket("late", ["rule"], "board", late), ticket("early", ["change"])], commits, admissions)?.ticket.id).toBe("early")
    expect(chooseAmong([], commits, admissions)).toBeNull()
  })
})

describe("the forwarder", () => {
  const stops: (() => Promise<unknown>)[] = []
  afterEach(async () => void (await Promise.all(stops.splice(0).map(stop => stop()))))

  // Every answer of this vendor is another one.
  function start(...statuses: number[]) {
    let answers = 0
    const vendor = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ answer: ++answers, model: "m", usage: { total_tokens: 7 } }, { status: statuses[answers - 1] ?? 200 }) })
    const yaml = JSON.stringify({ profiles: { main: { adapter: "deepseek", baseUrl: vendor.url.href } }, generation: "main" })
    const forwarder = startForwarder(yaml)
    stops.push(() => vendor.stop(true), () => forwarder.stop())
    return forwarder
  }
  async function call(forwarder: Forwarder, state: string, isProvider: boolean, body = "{}") {
    const { profiles } = Bun.YAML.parse(forwarder.modelConfigFor(state)) as { profiles: Record<string, { baseUrl: string }> }
    const profile = Object.keys(profiles).find(name => name.endsWith("-of-providers") === isProvider)!
    const response = await fetch(`${profiles[profile]!.baseUrl}/chat/completions`, { method: "POST", body })
    return ((await response.json()) as { answer: number }).answer
  }

  test("gives the same extraction to every state, and the next one to a repeated request", async () => {
    const forwarder = start()
    expect([await call(forwarder, "a", true), await call(forwarder, "a", true)]).toEqual([1, 2])
    expect([await call(forwarder, "b", true), await call(forwarder, "b", true)]).toEqual([1, 2])
    expect(await call(forwarder, "b", true, '{"other":1}')).toBe(3)
    expect(forwarder.calls.map(({ reused }) => reused)).toEqual([false, false, true, true, false])
  })

  test("never shares a judgment or a failure", async () => {
    const forwarder = start()
    expect([await call(forwarder, "a", false), await call(forwarder, "b", false)]).toEqual([1, 2])
    const failing = start(500, 500)
    expect([await call(failing, "a", true), await call(failing, "b", true)]).toEqual([1, 2])
    expect(failing.calls.map(({ status }) => status)).toEqual([500, 500])
    expect(failing.refusal()).toBeNull()
  })

  test.each([401, 402])("asks the vendor nothing more after a refusal with %p", async status => {
    const forwarder = start(200, status)
    expect([await call(forwarder, "a", false), await call(forwarder, "a", false)]).toEqual([1, 2])
    await expect(call(forwarder, "b", false)).rejects.toThrow()
    expect(forwarder.refusal()).toMatchObject({ status })
    expect(forwarder.calls).toHaveLength(2)
  })
})

describe("an aborted repetition", () => {
  const failure = (message: string) => ({ events: [{ name: "call.ended", data: { failure: { message } } }] })
  const record = (name: string, from: string | null, ...messages: string[]) => ({ name, origin: from && { name: from }, error: null, runs: messages.map(failure) }) as unknown as StateRecord
  const branches = ["control", "a", "b"].map(name => ({ name }))
  const refused = "The provider account cannot pay for the call (HTTP 402)"

  test("loses the refused states, those built on them and those that never ended", () => {
    const records = [record("known-1", null), record("known-2", null, refused), record("control", "known-1", "The run passed its deadline"), record("a", "known-2")]
    expect([...invalidIn(records, branches, true).keys()]).toEqual(["known-2", "a", "b"])
  })

  test("is not every repetition with a failure", () => {
    const records = [record("control", null, "The provider answered with HTTP 500")]
    expect(invalidIn(records, branches, true).size).toBe(0)
    expect([...invalidIn(records, branches, false).keys()]).toEqual(["a", "b"])
  })

  test("has neither passes nor failures for what is invalid", async () => {
    const score = scoreRepetition([], await loadExpectations("gate3/development"), {}, null)
    const { group, states, passed } = withoutInvalid(score, new Map([["b", "it was cut off before its end"]]))
    expect(passed).toBe(false)
    // The first four compare the three worlds.
    expect(group.map(({ detail }) => detail.startsWith("invalid"))).toEqual([true, true, true, true, false, false, false])
    expect(states.filter(({ checks }) => checks.every(({ passed }) => passed === null)).map(({ name }) => name)).toEqual(["b"])
  })
})
