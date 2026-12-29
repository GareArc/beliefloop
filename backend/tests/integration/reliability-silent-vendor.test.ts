// A vendor that takes every request and never answers, for each kind of paid work beside the investigations. SIMULATED: that
// vendor, the time and the encoder. One call is allowed at a time, so whatever kept its place would hold up the next kind.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import { SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { compose, DEFAULT_SETTINGS } from "../../src/composition"
import { createModelCallRecords } from "../../src/infrastructure/postgres/model-call-records"
import { ControlledClock } from "../clock"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { eventsIn } from "../requests"
import { admitEvidence, SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(30_000)
process.env[SIMULATED_KEY] = "sk-simulated"

let asked = Promise.withResolvers<void>()
let requests = 0
const vendor = Bun.serve({
  port: 0,
  idleTimeout: 0,
  fetch() {
    requests++
    asked.resolve()
    return new Promise<Response>(() => {})
  },
})
afterAll(() => vendor.stop(true))

test("each kind of work gives a silent vendor up at its deadline, keeps what waits, and gives its place to the next one", async () => {
  const database = await createEmptyDatabase()
  const clock = new ControlledClock(Date.now())
  const logged: unknown[] = []
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: (...entry) => void logged.push(entry), clock, github: new FakeGitHub([]), encoder: encoderA(), modelDefaults: { ...simulatedModels(`${vendor.url.origin}/v1`), concurrentCalls: 1 }, settings: { ...DEFAULT_SETTINGS, maintenance: { ...DEFAULT_SETTINGS.maintenance, sample: 1 } } },
  )
  const send = (method: string, path: string, body: object) => app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: "alex", "Content-Type": "application/json" }, body: JSON.stringify(body) })
  async function giveUpAfter<T>(timeoutMs: number, work: Promise<T>): Promise<T> {
    await asked.promise
    asked = Promise.withResolvers()
    expect(clock.isWaitingFor(timeoutMs)).toBe(true)
    clock.advance(timeoutMs)
    return work
  }
  try {
    await app.sources.addDocument({ name: "secret-plan.md", content: "Exports are written as CSV." })
    expect(await giveUpAfter(1_800_000, app.sources.drain())).toMatchObject({ admitted: 0, pending: 1 })

    const created = (await (await send("POST", "/api/me/assistant/conversations", {})).json()) as any
    const answer = await send("POST", `/api/me/assistant/conversations/${created.conversation.id}/messages`, { text: "How are exports written?" })
    const events = eventsIn(await giveUpAfter(120_000, answer.text())) as any[]
    expect(events.at(-1)).toMatchObject({ type: "failed", error: { message: "The answer took too long" } })

    // Of two sources, because Dream asks nobody about a Belief that it can compare with nothing.
    for (const source of ["one", "another"]) await admitEvidence(app.core, source)
    await app.memory.sync.catchUp()
    expect(await giveUpAfter(180_000, app.investigations.maintenance.pass())).toEqual([])
    expect(requests).toBe(3)

    // A test of the provider is no run, and has a deadline of its own in real time.
    const check = (await (await send("POST", "/api/settings/models/providers/deepseek/test", {})).json()) as any
    expect(check).toMatchObject({ outcome: "unavailable", isKeyValid: null })

    const lines = await createModelCallRecords(app.database).linesBetween(new Date(0), new Date(Date.now() + 86_400_000))
    const unknown = { known: null, unknownCalls: 1 }
    const givenUp = (role: string) => expect.objectContaining({ role, calls: 1, failed: 1, unfinished: 0, totalTokens: unknown, estimatedCostUsd: unknown })
    expect(lines).toHaveLength(3)
    expect(lines).toEqual(expect.arrayContaining(["provider", "assistant", "dream"].map(givenUp)))
    expect(logged).toContainEqual(["delivery_settled", expect.objectContaining({ state: "pending", code: "timeout" })])
    expect(logged).toContainEqual(["maintenance_failed", expect.objectContaining({ code: "timeout" })])
    for (const content of ["sk-simulated", "Exports are written", "How are exports"]) expect(JSON.stringify(logged)).not.toContain(content)
  } finally {
    await app.close()
    await database.drop()
  }
})
