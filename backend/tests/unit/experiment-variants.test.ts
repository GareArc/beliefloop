import { afterEach, describe, expect, test } from "bun:test"
import { z } from "zod"
import { type ExecutionContext, type GenerationRequest, type GenerationResult, type Investigator, type ModelGateway, ModelPurpose, type ModelUsage, OperationError, OperationErrorCode, type RunActor } from "@beliefloop/contracts"
import { damage, linksByCode, LocalLabel, type LocalNote, pairsToJudge, pathsOf, renderAssistance } from "../../scripts/experiment-assistance"
import { PLAIN_WRITE, plainAnswer, toSeedAnswer } from "../../scripts/experiment-prompts"
import { rateAt } from "../../scripts/experiment-runs"
import { change, counted, installEffort, recordsIn, type Setting, type Snapshot, type Variant, VARIANTS, vary } from "../../scripts/experiment-variants"
import { INVESTIGATOR } from "../../src/modules/investigation/prompts"

const record = (key: string, claim: string, source: string) => ({ key, kind: "observed", subject: key, aspect: "value", claim, scope: "all", sources: [source] })
const RECORDS = [record("S1", "profile slate has timeout_seconds 12", "D1 L1"), record("B1", "reservationClient uses profile slate", "D2 L1"), record("B2", "reservationClient must answer in 10 seconds", "D3 L1"), record("B3", "the canteen serves soup", "D4 L1")]
const situation = (request: string) => `Seeds:\n${JSON.stringify(RECORDS[0])}\n\nOpened so far:\n${RECORDS.slice(1).map(entry => JSON.stringify(entry)).join("\n")}\n\nSearched so far: []\n\n${request}`
const FINAL = "No more tools are available. Answer now from what was opened, with exactly one result for each of S1, S2. Where"
const usage: ModelUsage = { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, reasoningTokens: 50, totalTokens: 1100 } as ModelUsage

type Asked = GenerationRequest<unknown>
const requestOf = (content: string, tools = 0): Asked => ({ instructions: INVESTIGATOR.instructions, messages: [{ role: "user", content }], tools: Array.from({ length: tools }, () => ({ name: "search", description: "", input_schema: {} })), output: z.unknown(), maxOutputTokens: 16_000, purpose: ModelPurpose.Judgment }) as unknown as Asked

// Runs the given requests as an Investigator would, with a gateway that answers with `reply`.
async function investigate(variant: Variant, requests: Asked[], reply: (request: Asked) => unknown, snapshot: Snapshot | null = null) {
  const asked: { request: Asked; remaining: { tokens: number; modelCalls: number } }[] = []
  const results: GenerationResult<unknown>[] = []
  const left: { tokens: number; modelCalls: number }[] = []
  const gateway = {
    async generate(request: Asked, context: ExecutionContext<RunActor>) {
      asked.push({ request, remaining: context.allowance.remaining() })
      if (!context.allowance.startCall()) throw new OperationError(OperationErrorCode.BudgetExhausted, "no call left")
      context.allowance.recordUsage(usage)
      return { trace: { runId: "run", sequence: 0 }, usage, type: "output", output: reply(request) }
    },
  } as unknown as ModelGateway
  const create = (ports: { gateway: ModelGateway }) =>
    ({
      async investigate(_: unknown, context: ExecutionContext<RunActor>) {
        for (const request of requests) {
          results.push(await ports.gateway.generate(request, context))
          left.push(context.allowance.remaining())
        }
      },
    }) as unknown as Investigator
  const digests: string[] = []
  const setting: Setting = { name: "test", variant, scenario: "case", seedsInGroup: 2, limits: { tokens: 5_000, calls: 10 }, snapshot, notes: [], goldPath: [], nameOf: new Map(), note() {}, admit() {}, sawEvidence: digest => digests.push(digest) }
  const hard = { tokens: 1_000_000, modelCalls: 100 }
  const context = { allowance: { remaining: () => ({ ...hard }), startCall: () => (hard.modelCalls -= 1) >= 0, recordUsage: (used: ModelUsage | null) => { hard.tokens -= used?.totalTokens ?? 0 } } } as unknown as Parameters<Investigator["investigate"]>[1]
  await vary(create, { gateway, read: {} as never }, setting).investigate({ seeds: [{}, {}] } as never, context)
  return { asked, results, left, digests }
}
const each = (request: Asked) => ({ results: [{ seed: /This answer is for (S\d)/.exec(String(request.messages.at(-1)!.content))?.[1] ?? "all" }] })

describe("the wrapper of the reasoning experiments", () => {
  test("The control sends the request of the Investigator unchanged", async () => {
    const request = requestOf(situation(FINAL))
    const { asked } = await investigate(VARIANTS.final!, [request], each)
    expect(asked.map(({ request }) => request)).toEqual([request])
  })

  test("Hints stand between the records and the searches and take no record away", () => {
    const request = requestOf(situation(FINAL))
    const text = String(change(request, { variant: VARIANTS.links!, notes: [], goldPath: [], nameOf: new Map() }).messages[0]!.content)
    expect(recordsIn(text)).toEqual(RECORDS as never)
    expect(text).toContain("They are no evidence")
    expect(text.replace(/\n\nHints, [\s\S]*?(?=\n\nSearched so far)/, "")).toBe(situation(FINAL))
  })

  test("One answer per Seed comes from the same records, and code joins them", async () => {
    const { asked, results } = await investigate(VARIANTS.each!, [requestOf(situation(FINAL))], each)
    expect(asked.map(({ request }) => recordsIn(String(request.messages[0]!.content)).length)).toEqual([4, 4])
    expect(results[0]).toMatchObject({ output: { results: [{ seed: "S1" }, { seed: "S2" }] } })
  })

  test("A shared exploration ends in one answer per Seed in the same conversation", async () => {
    const { asked, results } = await investigate(VARIANTS["shared-each"]!, [requestOf(situation("Investigate with the tools, or answer now if this is enough. The answer needs exactly one result for each of S1, S2."), 1)], each)
    expect(asked.map(({ request }) => request.tools.length)).toEqual([1, 1, 1])
    expect(String(asked[0]!.request.messages[0]!.content)).not.toContain("exactly one result")
    expect(String(asked[1]!.request.messages[0]!.content)).toStartWith(String(asked[0]!.request.messages[0]!.content))
    expect(results[0]).toMatchObject({ output: { results: [{ seed: "S1" }, { seed: "S2" }] } })
  })

  test("A separate answer covers all Seeds in the conversation of the exploration", async () => {
    const { asked } = await investigate(VARIANTS["answers-low"]!, [requestOf(situation("Investigate with the tools, or answer now if this is enough. The answer needs exactly one result for each of S1, S2."), 1)], each)
    expect(asked).toHaveLength(2)
    expect(String(asked[1]!.request.messages.at(-1)!.content)).toEndWith("exactly one result for each of S1, S2.")
  })

  test("Recorded rounds are replayed without a call, and then only the last two calls are left", async () => {
    const snapshot: Snapshot = { run: "r", scenario: "case", seeds: ["a"], plan: { seeds: [] }, rounds: [[{ id: "1", name: "search", input: {} }]] }
    const { asked, results, left } = await investigate(VARIANTS.final!, [{ ...requestOf("plan"), purpose: ModelPurpose.Planning }, requestOf(situation("x"), 1), requestOf(situation(FINAL))], each, snapshot)
    expect(results.map(({ type }) => type)).toEqual(["output", "tool_calls", "output"])
    expect(asked).toHaveLength(1)
    expect(left.map(({ modelCalls }) => modelCalls > 2)).toEqual([true, false, false])
  })

  test("Cached input counts a fiftieth only where the variant says so", () => {
    expect(counted(usage, "all")).toBe(1100)
    expect(counted(usage, undefined)).toBe(1100)
    expect(counted(usage, "new")).toBe(200 + 16 + 100)
  })

  test("A cut-off answer is asked for once more without reasoning, although nothing of the limit is left", async () => {
    let calls = 0
    const { asked, results } = await investigate({ why: "", hasReserve: true, tokens: () => 1_100 }, [requestOf(situation(FINAL))], request => {
      calls += 1
      if (calls === 1) throw new OperationError(OperationErrorCode.TruncatedOutput, "cut off")
      return each(request)
    })
    expect(asked[1]!.remaining.tokens).toBeGreaterThan(10_000)
    expect(results).toHaveLength(1)
  })
})

describe("the reasoning effort", () => {
  const original = globalThis.fetch
  afterEach(() => void (globalThis.fetch = original))
  test("It is added only for the vendor, only in an experiment, and only where the variant asks for it", async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = []
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) })
      return Response.json({ model: "m", choices: [{ finish_reason: "stop", message: {} }] })
    }, { preconnect: original.preconnect })
    installEffort("vendor.example.com")
    const post = (host: string) => fetch(`https://${host}/chat`, { method: "POST", body: JSON.stringify({ max_tokens: 5 }) })
    await post("vendor.example.com")
    expect(sent[0]!.body).toEqual({ max_tokens: 5 })
    const gateway = { generate: async () => (await post("vendor.example.com"), await post("other.example.com"), { trace: {}, usage: null, type: "output", output: {} }) } as unknown as ModelGateway
    for (const effort of ["low", "none"] as const) {
      sent.length = 0
      const create = (ports: { gateway: ModelGateway }) => ({ investigate: (_: unknown, context: never) => ports.gateway.generate(requestOf(situation(FINAL)), context) }) as unknown as Investigator
      await vary(create, { gateway, read: {} as never }, { name: "t", variant: { why: "", effort }, scenario: "c", seedsInGroup: 1, limits: { tokens: 1, calls: 1 }, snapshot: null, notes: [], goldPath: [], nameOf: new Map(), note() {}, admit() {}, sawEvidence() {} }).investigate({ seeds: [] } as never, { allowance: {} } as never)
      expect(sent[0]!.body).toEqual(effort === "low" ? { max_tokens: 5, thinking: { type: "enabled" }, reasoning_effort: "low" } : { max_tokens: 5, thinking: { type: "disabled" } })
      expect(sent[1]!.body).toEqual({ max_tokens: 5 })
    }
  })
  test("Peak prices hold on workdays only", () => {
    expect(["2026-12-27T02:00Z", "2026-12-28T02:00Z", "2026-12-28T05:00Z", "2026-12-28T09:59Z"].map(at => rateAt(new Date(at)))).toEqual(["off-peak", "peak", "off-peak", "peak"])
  })
})

describe("the plain answer", () => {
  const entry = {
    seed: "S1", comparison: "different", rationale: "The timeout exceeds the limit [S1, B2]. B3 is about another service, and F7 is a field of a file.", rule: null, unknown: null,
    inferences: [{ subject: "client", aspect: "timeout", claim: "It can wait too long [S1, B1, B2].", scope: "all", confidence: "medium", reason: "B1 connects both.", ask: { question: "Is this intended?", reason: "The scan ends first [B2].", against: "B2", delivery: "board" } }], questions: [],
  }
  test("Code collects what a text names, takes the keys out of it and notes what was set aside", () => {
    expect(toSeedAnswer(entry, ["S1", "B1", "B2", "B3"])).toMatchObject({ evidence: ["S1", "B2", "B3"], inferences: [{ claim: "It can wait too long.", evidence: ["S1", "B1", "B2"], ask: { against: "B2" } }], set_aside: [{ key: "B3" }] })
  })
  test("An entry of another form reaches the checks of the Investigator as it is", () => {
    expect(plainAnswer([]).parse({ results: [{ seed: "S1" }] })).toEqual({ results: [{ seed: "S1" }] })
  })
  test("The instructions still have the place that it changes", () => {
    expect(PLAIN_WRITE(INVESTIGATOR.instructions)).toContain("Code collects them")
  })
})

describe("the hints", () => {
  const note = (a: string, b: string, label: LocalNote["label"]): LocalNote => ({ pair: [a, b], label, isSure: true })
  test("Code links records by shared names and asks a judge only about these", () => {
    expect(linksByCode(RECORDS as never)).toEqual([{ names: ["profile", "slate"], in: ["S1", "B1"] }, { names: ["reservationclient"], in: ["B1", "B2"] }])
    expect(pairsToJudge(RECORDS as never).map(pair => pair.map(({ key }) => key).join())).not.toContain("S1,B3")
  })
  test("A path needs a step between the Seed and the rule, whatever the order of a pair", () => {
    const notes = [note("B1", "S1", LocalLabel.Uses), note("B1", "B2", LocalLabel.Governs), note("S1", "B3", LocalLabel.Governs)]
    expect(pathsOf(notes, RECORDS as never)).toEqual([["S1", "B1", "B2"]])
  })
  test("Damage is the same in every run, and nothing to say adds nothing", () => {
    const notes = Array.from({ length: 30 }, (_, index) => note("S1", `B${index}`, LocalLabel.Uses))
    const about = { labelled: ["B1"], names: ["S1", "B1", "X"], seeds: ["S1"] }
    expect(damage("wrong", notes, about)).toEqual(damage("wrong", notes, about))
    const wrong = damage("wrong", notes, about).filter(({ label }) => label !== LocalLabel.Uses).length
    expect(wrong).toBeGreaterThan(4)
    expect(wrong).toBeLessThan(17)
    expect(damage("incomplete", notes, about)).toHaveLength(29)
    expect(damage("misleading", [], about).map(({ pair }) => pair)).toEqual([["S1", "X"], ["S1", "X"]])
    expect(renderAssistance({ links: [], local: [], paths: [] })).toBe("")
  })
})
