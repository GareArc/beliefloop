// One Belief from its source to its retirement, over the HTTP API of the application that a normal start builds, on a clean
// PostgreSQL. SIMULATED: GitHub, the encoder, which hashes words, and the answers of the model. So this shows structure,
// order and recovery, and says nothing about judgment.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type Belief, BeliefState, beliefAsOf } from "@beliefloop/contracts"
import { API_OPERATIONS, type ApiOperations, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { CONCLUSIONS, DISCUSSION, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { systemClock } from "../../src/shared/clock"
import type { z } from "zod"
import { FakeGitHub, fromScenario } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { keyOf, recordsIn } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { answerAsVendor, type VendorOptions, WEB_CHANGE, WEB_CONCLUSION, WEB_RULE } from "../simulated-vendor"
import { TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const ANSWER = TWO_DEFAULTS[0]!.claim
const LOST_PREMISE = "The rule that it rests on was withdrawn"
const REPLACED = "The conclusion of the discussion replaces the limit"
// Dream adds the words that it quoted.
const RECORDED_REASON = `${REPLACED}. It says: "${ANSWER}"`
const answers: VendorOptions = {
  isUrgent: true,
  skepticAsks: false,
  concludes: true,
  asked: [],
  // The conclusion of the people replaces the rule. What was concluded from the rule falls with it.
  maintain(messages) {
    const [target] = recordsIn(messages).filter(({ key }) => key === "S1")
    if (target!.claim === WEB_CONCLUSION) return { rationale: "It lost its premise", retire: [{ record: "S1", because: "lost_premise", reason: LOST_PREMISE }] }
    if (target!.claim !== WEB_RULE) return { rationale: "Nothing replaces it", retire: [] }
    return { rationale: "People decided otherwise", retire: [{ record: "S1", by: keyOf(messages, ANSWER), because: "stated", scope: "same", quote: ANSWER, reason: REPLACED }] }
  },
}
const vendor = Bun.serve({
  port: 0,
  fetch: async request => Response.json(answerAsVendor(((await request.json()) as { messages: { role: string; content: string }[] }).messages, answers)),
})
afterAll(() => vendor.stop(true))

const call = (app: Application) =>
  async function <K extends keyof ApiOperations>(name: K, params: Record<string, string> = {}, body?: object): Promise<z.output<ApiOperations[K]["response"]>> {
    const { method, path, response } = API_OPERATIONS[name]
    const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(value)), path as string)
    const headers = { "Content-Type": "application/json", [SIMULATED_MEMBER_HEADER]: "alex" }
    const answer = await app.api.fetch(new Request(`http://local${url}`, { method, headers, ...(body && { body: JSON.stringify(body) }) }))
    const text = await answer.text()
    if (!answer.ok) throw new Error(`${name} answered ${answer.status}: ${text}`)
    return response.parse(JSON.parse(text)) as z.output<ApiOperations[K]["response"]>
  }

test("a Belief is admitted, investigated, asked about, answered and retired, and its history stays what it was", async () => {
  const empty = await createEmptyDatabase()
  let ahead = 0
  const clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
  const start = () =>
    compose(
      { databaseUrl: empty.url, memoryDatabaseUrl: memoryUrlOf(empty.url), host: "127.0.0.1", port: 0 },
      {
        identity: SIMULATED_IDENTITY,
        log: () => {},
        clock,
        settings: { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 20, maintenance: { ...DEFAULT_SETTINGS.maintenance, sample: 0 } },
        modelDefaults: simulatedModels(vendor.url.href.replace(/\/$/, "/v1")),
        encoder: encoderA(),
        github: new FakeGitHub([fromScenario("webLimit")]),
      },
    )
  const close = async (app: Application) => {
    await app.investigations.runtime.stop()
    await app.close()
  }
  let app = await start()
  try {
    let api = call(app)
    const beliefsNow = async () => (await app.core.snapshot()).beliefs
    const named = async (claim: string): Promise<Belief> => {
      const found = (await beliefsNow()).filter(belief => belief.claim === claim)
      expect(found).toHaveLength(1)
      return found[0]!
    }
    const drain = async () => expect(await app.investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0, halted: false, waitingSeeds: 0 })

    // 1 and 2: a source is admitted, and Provider creates Beliefs from it.
    await app.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
    await app.sources.drain()
    await app.sources.addRepository(PULL_REQUESTS.webLimit.repository)
    await app.sources.backfill(PULL_REQUESTS.webLimit.repository)
    expect(await app.sources.drain()).toMatchObject({ admitted: 1, failed: 0, pending: 0 })
    const rule = await named(WEB_RULE)
    expect(rule).toMatchObject({ kind: "asserted", state: "active", basis: { source_refs: [{ locator: "L2" }] } })
    expect(rule).not.toHaveProperty("retirement")

    // 3 and 4: the change is investigated, and a conclusion is drawn from it and the rule.
    await drain()
    const conclusion = await named(WEB_CONCLUSION)
    const change = await named(WEB_CHANGE)
    expect(conclusion).toMatchObject({ kind: "inferred", state: "active" })
    expect(conclusion.basis.premise_refs).toEqual(expect.arrayContaining([{ belief_id: rule.id }, { belief_id: change.id }]))

    // 5 and 6: the question waits in private, is verified, and becomes one Ticket.
    expect((await api("listFindings")).total).toBe(0)
    ahead += DEFAULT_SETTINGS.candidates.quietMs
    await drain()
    const findings = await api("listFindings")
    expect(findings.items).toMatchObject([{ status: "open", delivery: "notify", commentCount: 0 }])
    const params = { ticketId: findings.items[0]!.id }
    const published = await api("getTicket", params)
    expect(published).toMatchObject({ target: { belief_id: conclusion.id }, premises: expect.arrayContaining([{ belief_id: rule.id }]) })
    const openTrace = await api("getTicketTrace", params)
    const seenOpen = openTrace.nodes.find(({ ref }) => ref.belief_id === rule.id)!
    expect(seenOpen).toMatchObject({ observed: { state: "active" }, belief: { state: "active", retiredAt: null } })

    // 7: comments alone change nothing. The conclusion closes the Ticket for good.
    const before = await beliefsNow()
    await api("addComment", params, { text: DISCUSSION[0]!.text })
    expect(await app.interaction.processResolutions()).toEqual([])
    expect(await beliefsNow()).toEqual(before)
    await api("resolveTicket", params, { conclusion: CONCLUSIONS.scoped.text })
    await expect(api("addComment", params, { text: "One more thing" })).rejects.toThrow("409")

    // 8 and 9: the frozen discussion is admitted once and gives new Beliefs.
    const lastConclusion = async () => (await api("getRuntime")).components.find(({ kind }) => kind === "conclusions")!.lastSuccessAt
    expect(await lastConclusion()).toBeNull()
    expect(await app.interaction.processResolutions()).toMatchObject([{ ticketId: params.ticketId, admission: { status: "admitted" } }])
    const read = (await api("listTasks")).items.filter(({ kind }) => kind === "conclusion")
    expect(read.map(({ state, finishedAt }) => [state, finishedAt])).toEqual([["succeeded", await lastConclusion()]])
    expect(await lastConclusion()).toBeString()
    expect(await app.interaction.processResolutions()).toEqual([])
    const answer = await named(ANSWER)
    expect(answer).toMatchObject({ kind: "asserted", state: "active" })
    await drain()

    // 10: Dream retires the rule in favour of the answer, and then the conclusion, which has nothing in its place.
    ahead += 1_000
    await app.investigations.maintenance.pass()
    const retiredRule = await named(WEB_RULE)
    const retiredConclusion = await named(WEB_CONCLUSION)
    expect(retiredRule).toEqual({ ...rule, state: "retired", retirement: { at: expect.any(String) as unknown as string, watermark: expect.any(Number) as unknown as number, reason: RECORDED_REASON, replaced_by: { belief_id: answer.id } } })
    expect(retiredConclusion).toEqual({ ...conclusion, state: "retired", retirement: { at: expect.any(String) as unknown as string, watermark: expect.any(Number) as unknown as number, reason: LOST_PREMISE } })
    expect(retiredConclusion.retirement!.watermark).toBeGreaterThan(retiredRule.retirement!.watermark)
    expect(beliefAsOf(retiredRule, rule.created_watermark)).toEqual(rule)

    // What the product shows from here on. It is asked again after a restart.
    const look = async () => {
      await app.memory.sync.catchUp()
      const search = async (include_retired: boolean) => (await app.memory.read.search({ text: WEB_RULE, include_retired, limit: 20 }, { outsideRun: true })).hits.map(({ belief_id }) => belief_id)
      return {
        beliefs: await beliefsNow(),
        detail: await api("getBelief", { beliefId: rule.id }),
        replacements: await api("getBeliefReplacements", { beliefId: rule.id }),
        graph: await api("getBeliefGraph", { beliefId: conclusion.id }),
        related: await api("listRelated", { key: `belief:${rule.id}` }),
        ticket: await api("getTicket", params),
        trace: await api("getTicketTrace", params),
        judgment: await api("getJudgment", { operationId: published.judgment.operationId }),
        active: (await search(false)).toSorted(),
        everything: (await search(true)).toSorted(),
      }
    }
    const shown = await look()

    // 11: Memory offers only what is Active, unless somebody asks for all. Discovery shows both ends of the replacement.
    expect(shown.active).toContain(answer.id)
    expect(shown.active).not.toContain(rule.id)
    expect(shown.active).not.toContain(conclusion.id)
    expect(shown.everything).toEqual(expect.arrayContaining([answer.id, rule.id, conclusion.id]))
    expect(shown.detail).toMatchObject({
      belief: retiredRule,
      created: { actor: { kind: ActorKind.Provider }, at: rule.created_at },
      retired: { actor: { kind: ActorKind.Dream }, at: retiredRule.retirement!.at },
      replacedBy: { ref: { belief_id: answer.id }, state: "active" },
    })
    expect(shown.replacements).toMatchObject({ current: { ref: { belief_id: answer.id } }, steps: [{ reason: RECORDED_REASON }] })
    expect(shown.graph.graph.nodes.filter(node => node.kind === "belief" && node.ref.belief_id === rule.id)).toHaveLength(1)
    expect(shown.related.groups.flatMap(({ entities }) => entities.map(({ key }) => key))).toContain(`belief:${conclusion.id}`)

    // 12 to 14: the closed Ticket and its Trace lead to the same evidence as before. The run saw the rule Active, at the time
    // of its read, and the present state stands beside it.
    expect(shown.ticket).toMatchObject({ finding: { status: "resolved" }, target: published.target, premises: published.premises, canComment: false })
    expect(shown.ticket.cited.find(({ ref }) => ref.belief_id === rule.id)).toMatchObject({ isActive: false, belief: retiredRule, sources: rule.basis.source_refs.map(ref => ({ ref })) })
    expect(shown.trace.missing).toEqual([])
    expect(shown.trace.nodes.map(({ ref }) => ref)).toEqual(expect.arrayContaining(openTrace.nodes.map(({ ref }) => ref)))
    expect(shown.trace.sources).toEqual(expect.arrayContaining(openTrace.sources))
    const seen = shown.trace.nodes.find(({ ref }) => ref.belief_id === rule.id)!
    expect(seen.observed).toEqual(seenOpen.observed)
    expect(seen.belief).toMatchObject({ state: BeliefState.Retired, createdAt: rule.created_at, retiredAt: retiredRule.retirement!.at })
    expect(Date.parse(seen.observed!.at)).toBeLessThan(Date.parse(retiredRule.retirement!.at))
    expect(shown.judgment.beliefs.find(({ ref }) => ref.belief_id === rule.id)).toMatchObject({ observed: { state: "active" }, belief: { state: "retired" } })
    const fragment = await api("getSourceFragment", { sourceId: rule.basis.source_refs[0]!.source_id })
    expect(fragment.lines.map(({ text }) => text).join("\n")).toContain(WEB_RULE)

    // 15: a restart finds all of it again, repeats nothing, and an index that is built anew says the same.
    const { watermark } = await app.core.snapshot()
    await close(app)
    app = await start()
    api = call(app)
    await drain()
    expect(await app.interaction.processResolutions()).toEqual([])
    expect(await app.investigations.maintenance.pass()).toEqual([])
    expect((await app.core.snapshot()).watermark).toBe(watermark)
    expect(await look()).toEqual(shown)
    await app.memory.sync.rebuild()
    expect(await look()).toEqual(shown)
  } finally {
    await close(app)
    await empty.drop()
  }
})
