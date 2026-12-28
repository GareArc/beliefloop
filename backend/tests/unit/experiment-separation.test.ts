import { tmpdir } from "node:os"
import { createLedger } from "../../scripts/experiment-runs"
import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { type ExecutionContext, type GenerationRequest, type Investigator, type ModelGateway, ModelPurpose, type ModelUsage, OperationError, OperationErrorCode, type RunActor, type RunAllowance } from "@beliefloop/contracts"
import { BUDGETS, countedAs, createGroupAllowance } from "../../scripts/experiment-allowance"
import { compactInstructions, createCompact, rebuild } from "../../scripts/experiment-compact"
import { GATHER, separate, type Separated, separationOf } from "../../scripts/experiment-separation"
import type { Setting } from "../../scripts/experiment-variants"
import { SeedAnswer } from "../../src/modules/investigation/answer"
import { INVESTIGATOR } from "../../src/modules/investigation/prompts"

const usage = { inputTokens: 1_000, cachedInputTokens: 800, outputTokens: 100, reasoningTokens: 50, totalTokens: 1_100 } as ModelUsage
const hardAllowance = (): RunAllowance => ({ remaining: () => ({ tokens: 3_000_000, modelCalls: 100 }), startCall: () => true, recordUsage() {} })

describe("the allowance of a group", () => {
  test("A token counts as the budget says, and an output token by price costs four", () => {
    expect([countedAs(usage, "raw"), countedAs(usage, "adjusted"), countedAs(usage, "price")]).toEqual([1_100, 316, 616])
  })
  test("Answers at the same time cannot all start on the same last tokens", () => {
    const group = createGroupAllowance({ why: "", tokens: 10_000, calls: 10, counts: "raw" }, hardAllowance())
    // Each holds 2,000 to read and 2,500 to write.
    const shares = [1, 2, 3, 4].map(() => group.shareFor(2_000))
    expect(shares.map(share => share.startCall())).toEqual([true, true, true, false])
    shares.slice(0, 3).forEach(share => share.recordUsage(usage))
    expect(group.used).toEqual({ calls: 3, tokens: 3_300, refused: 1, withoutUsage: 0 })
    expect(group.whole.remaining()).toEqual({ tokens: 6_700, modelCalls: 7 })
  })
  test("Calls are refused at the limit, whoever makes them", () => {
    const group = createGroupAllowance({ why: "", tokens: 1_000_000, calls: 2, counts: "raw" }, hardAllowance())
    expect([group.whole.startCall(), group.shareFor(10).startCall(), group.whole.startCall()]).toEqual([true, true, false])
  })
})

describe("the names of the variants", () => {
  test("A name says everything that differs", () => {
    expect(separationOf("gather-each-low@money+scaled+save")).toEqual({ isGathering: true, isEach: true, isLow: true, isCompact: false, budget: "money", clock: "scaled", isSaving: true })
    expect(separationOf("together@product")).toMatchObject({ isGathering: false, isEach: false, isLow: false, clock: "half", isSaving: false })
    expect(separationOf("group")).toBeNull()
    expect(() => separationOf("together@nothing")).toThrow("Unknown budget")
    expect(() => separationOf("together-each@product")).toThrow("only gathers")
  })
})

type Asked = GenerationRequest<unknown>
const EXPLORING = "Seeds: …\n\nInvestigate with the tools, or answer now if this is enough. The answer needs exactly one result for each of S1, S2, S3."
const CONCLUDING = "No more tools are available. Answer now from what was opened, with exactly one result for each of S1, S2, S3. Where"
const requestOf = (content: string, { tools = 0, purpose = ModelPurpose.Judgment as string } = {}) =>
  ({ instructions: INVESTIGATOR.instructions, messages: [{ role: "user", content }], tools: Array.from({ length: tools }, () => ({ name: "search", description: "", input_schema: {} })), output: z.unknown(), maxOutputTokens: 18_000, purpose }) as unknown as Asked

type Reply = { output?: unknown; toolCalls?: true; error?: OperationErrorCode; hangs?: true }
async function run(name: string, requests: Asked[], reply: (text: string, position: number) => Reply, { used = usage, timeoutMs = 180_000 } = {}) {
  const asked: { text: string; tools: number; maxOutputTokens: number }[] = []
  const shown: { tokens: number; modelCalls: number }[] = []
  const errors: unknown[] = []
  const results: unknown[] = []
  let budgetSeen = 0
  const gateway = {
    async generate(request: Asked, { allowance, signal }: ExecutionContext<RunActor>) {
      if (!allowance.startCall()) throw new OperationError(OperationErrorCode.BudgetExhausted, "no call left")
      const text = String(request.messages.at(-1)!.content)
      const { output, toolCalls, error, hangs } = reply(text, asked.push({ text, tools: request.tools.length, maxOutputTokens: request.maxOutputTokens }) - 1)
      if (hangs) await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new OperationError(OperationErrorCode.Timeout, "too slow"))))
      allowance.recordUsage(used)
      if (error) throw new OperationError(error, "failed")
      return toolCalls ? { type: "tool_calls", usage: used, message: { role: "assistant", content: "", toolCalls: [] } } : { type: "output", usage: used, output }
    },
  } as unknown as ModelGateway
  const create = (ports: { gateway: ModelGateway }) =>
    ({
      async investigate(_: unknown, context: ExecutionContext<RunActor>) {
        budgetSeen = context.budget.timeoutMs
        for (const request of requests) {
          results.push(await ports.gateway.generate(request, context).catch((error: unknown) => void errors.push(error)))
          shown.push(context.allowance.remaining())
        }
      },
    }) as unknown as Investigator
  const setting: Setting = { name, variant: { why: "" }, scenario: "case", seedsInGroup: 3, limits: { tokens: 0, calls: 0 }, snapshot: null, notes: [], goldPath: [], nameOf: new Map(), note() {}, admit() {}, sawEvidence() {} }
  const context = { allowance: hardAllowance(), budget: { timeoutMs }, signal: new AbortController().signal } as unknown as Parameters<Investigator["investigate"]>[1]
  const reports: Separated[] = []
  await separate(create, { gateway, read: {} as never }, setting, separationOf(name)!, done => reports.push(done)).investigate({ seeds: [{}, {}, {}] } as never, context)
  return { asked, shown, errors, results, budgetSeen, report: reports[0]! }
}
const seedIn = (text: string) => /This answer is for (S\d)/.exec(text)?.[1]
const each = (text: string): Reply => ({ output: { results: seedIn(text) ? [{ seed: seedIn(text) }] : [] } })

describe("exploration and answers apart", () => {
  test("The control sends what the Investigator sends", async () => {
    const { asked, budgetSeen } = await run("together@product", [requestOf(EXPLORING, { tools: 1 })], each)
    expect(asked).toEqual([{ text: EXPLORING, tools: 1, maxOutputTokens: 18_000 }])
    expect(budgetSeen).toBe(180_000)
  })
  test("A gathering exploration is told not to answer, and then one answer covers all Seeds", async () => {
    const { asked, report } = await run("gather@product", [requestOf(EXPLORING, { tools: 1 })], each)
    expect(asked[0]!.text).toContain(GATHER)
    expect(asked[0]!.text).not.toContain("exactly one result")
    expect(asked[1]!.text).toEndWith("exactly one result for each of S1, S2, S3.")
    expect(report).toMatchObject({ used: { calls: 2, tokens: 2_200 }, askedAfterDone: true })
  })
  test("Separate answers are charged to the group, and one that is refused costs only its Seed", async () => {
    const used = { ...usage, totalTokens: 26_000, inputTokens: 25_000, cachedInputTokens: 0, outputTokens: 1_000 } as ModelUsage
    const { results, report } = await run("gather-each@product", [requestOf(CONCLUDING)], each, { used })
    expect(results).toMatchObject([{ output: { results: [{ seed: "S1" }, { seed: "S2" }, { seed: "S3" }] } }])
    expect(report.used).toEqual({ calls: 3, tokens: 78_000, refused: 0, withoutUsage: 0 })
    // The same after one request of the exploration. The last tokens are gone before the third answer.
    const tight = await run("gather-each@product", [requestOf(EXPLORING, { tools: 1 })], each, { used })
    expect(tight.results).toMatchObject([{ output: { results: [{ seed: "S1" }, { seed: "S2" }] } }])
    expect(tight.report.answers.find(({ seed }) => seed === "S3")).toEqual({ seed: "S3", ending: "refused" })
    expect(tight.report.used.refused).toBe(1)
  })
  test("The exploration is shown less, so that its answers fit", async () => {
    const calls = async (name: string) => (await run(name, [requestOf(EXPLORING, { tools: 1 })], () => ({ toolCalls: true }))).shown[0]!
    expect(await calls("together@product")).toEqual({ tokens: 58_900, modelCalls: 9 })
    // The Investigator itself leaves room for one round and one answer, and that is all that gathering needs.
    expect(await calls("gather@product")).toEqual({ tokens: 58_900, modelCalls: 9 })
    // Two more answers that read the same again.
    expect(await calls("gather-each@product")).toEqual({ tokens: 54_900, modelCalls: 7 })
  })
  test("A cut-off answer costs its Seed alone", async () => {
    const { results, report } = await run("gather-each@product", [requestOf(CONCLUDING)], text => (seedIn(text) === "S2" ? { error: OperationErrorCode.TruncatedOutput } : each(text)))
    expect(results).toMatchObject([{ output: { results: [{ seed: "S1" }, { seed: "S3" }] } }])
    expect(report.answers).toContainEqual({ seed: "S2", ending: "cut off" })
  })
  test("With +save a slow answer costs its Seed alone, and no repair starts without time", async () => {
    const { results, errors, report } = await run("gather-each@product+save", [requestOf(CONCLUDING), requestOf("An earlier answer could not be accepted for S3.", { purpose: ModelPurpose.Repair })], text => (seedIn(text) === "S3" ? { hangs: true } : each(text)), { timeoutMs: 4_200 })
    expect(results[0]).toMatchObject({ output: { results: [{ seed: "S1" }, { seed: "S2" }] } })
    expect(report).toMatchObject({ repairSkipped: true })
    expect((errors[0] as OperationError).code).toBe(OperationErrorCode.BudgetExhausted)
  })
  test("A clock keeps time for the answers by the number of Seeds", async () => {
    const seen = async (name: string) => (await run(name, [], each)).budgetSeen / 2
    expect(await seen("gather@product+scaled")).toBeLessThan(180_000)
    expect(await seen("gather@product+fixed")).not.toBe(await seen("gather@product+scaled"))
  })
  test("Every arm of one budget has the same limits", () => {
    expect(BUDGETS.product).toMatchObject({ tokens: 60_000, calls: 10, counts: "raw" })
  })
})

describe("the compact answer", () => {
  const question = { about: "S1", question: "Is it intended?", reason: "The limit is lower.", against: "B2", urgent: false }
  const entry = { seed: "S1", comparison: "different", rationale: "It exceeds the limit.", records: [["B2", "rule"], ["F1", "depends"], ["B7", "other_scope"]], questions: [question] }
  const rebuilt = (given: unknown) => SeedAnswer.parse(rebuild(given).entry)

  test("It rebuilds the answer that the Investigator checks", () => {
    expect(rebuilt(entry)).toEqual({
      seed: "S1", comparison: "different", rationale: "It exceeds the limit.", evidence: ["B2", "F1"], rule: null, unknown: null, inferences: [],
      questions: [{ about: "S1", question: "Is it intended?", reason: "The limit is lower.", against: "B2", evidence: [], delivery: "board", topics: [] }], set_aside: [{ key: "B7", why: "It holds for another variant, place or period." }],
    } as never)
    expect(rebuilt({ ...entry, questions: [{ ...question, urgent: true }] }).questions[0]!.delivery).toBe("notify")
  })
  test("A rule beside an agreement is what the Seed complies with", () => {
    expect(rebuilt({ seed: "S1", comparison: "consistent", rationale: "It keeps the rule.", records: [["B2", "rule"]] })).toMatchObject({ rule: "B2", evidence: ["B2"] })
  })
  test("What a text names is no evidence, whether it is a record, a rejected one or the name of a part", () => {
    const given = { ...entry, rationale: "B9 says the same, B7 is about winter, and part F3 has the label S2.", records: [["B2", "rule"], ["B7", "other_scope"]] }
    expect(rebuilt(given)).toMatchObject({ evidence: ["B2"], set_aside: [{ key: "B7" }] })
    expect(JSON.stringify(rebuilt(given).questions[0]!.evidence)).toBe("[]")
  })
  test("Counterevidence and what qualifies a rule stay two records with their own roles", () => {
    expect(rebuilt({ seed: "S1", comparison: "explained", rationale: "The rule has an exception.", records: [["B2", "rule"], ["B3", "explains"], ["B4", "differs"]] })).toMatchObject({ evidence: ["B2", "B3", "B4"], rule: null, set_aside: [] })
  })
  test("The same record twice with one role is one record. With two roles nobody but the model decides", () => {
    expect(rebuilt({ ...entry, records: [["B2", "rule"], ["B2", "rule"]] }).evidence).toEqual(["B2"])
    const { problem, entry: kept } = rebuild({ ...entry, records: [["B2", "rule"], ["B2", "outdated"]] })
    expect(problem).toContain('B2 has the roles "rule" and "outdated"')
    expect(SeedAnswer.safeParse(kept).success).toBe(false)
  })
  test("Nothing is cut without a word: more than five set aside are refused", () => {
    const records = ["B1", "B2", "B3", "B4", "B5", "B6"].map(key => [key, "other_thing"])
    expect(SeedAnswer.safeParse(rebuild({ ...entry, records }).entry).success).toBe(false)
  })
  test("A question has to say what stands against it and whether it is urgent", () => {
    for (const field of ["against", "urgent"] as const) expect(rebuild({ ...entry, questions: [{ ...question, [field]: undefined }] }).problem).toContain(field)
  })
  test("One record can serve two Seeds, each with its own role", () => {
    expect([rebuilt({ ...entry, records: [["B2", "rule"]] }).evidence, rebuilt({ ...entry, seed: "S2", records: [["B2", "context"]] }).evidence]).toEqual([["B2"], ["B2"]])
  })
  test("The instructions still have the lines that it replaces, and a repair shows what the model wrote", () => {
    expect(compactInstructions(INVESTIGATOR.instructions)).not.toContain("set_aside")
    const compact = createCompact()
    const answer = compact(requestOf("x")).output.parse({ results: [entry] }) as { results: unknown[] }
    const repair = compact(requestOf(`S1:\n- wrong\nEarlier result: ${JSON.stringify(answer.results[0])}`))
    expect(String(repair.messages[0]!.content)).toBe(`S1:\n- wrong\nEarlier result: ${JSON.stringify(entry)}`)
  })
})

describe("The cap of a batch", () => {
  test("It stops a batch between two runs and refuses no call of a run that has started", async () => {
    const ledger = await createLedger(`${tmpdir()}/${crypto.randomUUID()}.jsonl`, 0.1)
    const finish = Promise.withResolvers<void>()
    const running = [ledger.whileRunning(() => finish.promise), ledger.whileRunning(() => finish.promise)]
    expect(ledger.whileRunning(async () => {})).rejects.toThrow("Not started")
    for (let call = 0; call < 20; call += 1) ledger.admit()
    finish.resolve()
    await Promise.all(running)
    expect(await ledger.whileRunning(async () => "started")).toBe("started")
  })
})
