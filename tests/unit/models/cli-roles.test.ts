// The real roles over the real gateway, drivers and processes. SIMULATED: the command-line tools, which play back what a
// ScriptedModel answered in the same place. So these tests check that a role cannot tell who answered, and not how well it does.
import { afterEach, describe, expect, test } from "bun:test"
import { ActorKind, AdmissionStatus, type ModelGateway, type ModelMessage, OperationErrorCode, RunKind, type TextGateway } from "../../../contracts"
import { createCliModels, createModelsFrom } from "../../../src/infrastructure/models"
import { ANSWER_BUDGET, createAnswering } from "../../../src/modules/assistant"
import type { CliDriver, CliProfile } from "../../../src/modules/models"
import { OPEN_GATE } from "../../../src/shared/paid-calls"
import { callsTurn, type FakeTurn, installTool, outputTurn } from "../../cli-harness"
import { as } from "../../contract/examples"
import { createMemoryTraceStore } from "../../contract/memory-trace-store"
import { SimulatedCore } from "../../doubles/cognitive-core"
import { SimulatedRead } from "../../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution } from "../../doubles/execution"
import { ScriptedModel, type ScriptedStep } from "../../doubles/model"
import { extracted, ingestionHarness } from "../../ingestion-harness"
import { admitLines, answering, answers, ask, calling, inference, investigationHarness, keyOf, plan, type RecordedCall, seedAnswer } from "../../investigation-harness"

const DRIVERS = ["claude-code", "codex", "antigravity"] as const satisfies CliDriver[]
const installed: { remove(): void }[] = []
afterEach(() => installed.splice(0).forEach(tool => tool.remove()))

function cliGateway(driver: CliDriver, turns: FakeTurn[], role: ActorKind | typeof RunKind.Assistant = ActorKind.Investigator) {
  const tool = installTool({ driver, turns })
  installed.push(tool)
  const profile: CliProfile = { adapter: "cli", name: "tool", driver, model: "model-1", provider: driver, installation: tool.installation, maxRequestBytes: 1_000_000, tools: true }
  const source = { generation: async () => ({ profile, apiKey: null, concurrentCalls: 4, priceOf: () => null }), embedding: () => Promise.reject(new Error("unused")) }
  const models = createModelsFrom(source, { embedding: { adapter: "transformers", name: "local", model: "Xenova/multilingual-e5-small", maxRequestBytes: 1 }, concurrentCalls: 4, missingSecrets: [] }, OPEN_GATE, createCliModels({ isSingleUser: async () => true }))
  return { tool, gateway: models.generation(role) as ModelGateway & TextGateway }
}

// Answers from the script and keeps each answer as a turn of a tool.
function recorded(steps: ScriptedStep[]) {
  const model = new ScriptedModel([...steps])
  const turns: FakeTurn[] = []
  const gateway: ModelGateway = {
    async generate(request, context) {
      const result = await model.generate(request, context)
      turns.push(result.type === "output" ? outputTurn(result.output) : callsTurn(result.message.toolCalls.map(({ name, input }) => ({ name, input }))))
      return result
    },
  }
  return { gateway, turns }
}

const RULE = "Export files are deleted after 30 days"
async function world() {
  const harness = investigationHarness()
  await admitLines(harness.core, "handbook", [{ claim: RULE, kind: "asserted" }])
  const [job] = await admitLines(harness.core, "export-job", [{ claim: "Nightly job keeps export files for 60 days" }])
  return { harness, job: job! }
}
const STEPS = [
  plan({ seed: "S1", queries: ["retention rule for export files"] }),
  calling(["search", { seeds: ["S1"], input: { text: "Export files" } }], ["read_source", { seeds: ["S1"], input: { source: "D2", lines: "L1" } }]),
  // Finds a difference and leaves it at that, so that the repair has work to do.
  answers(seedAnswer("S1", { comparison: "different" })),
  answering((messages: ModelMessage[]) => [seedAnswer("S1", { comparison: "different", inferences: [inference(["S1", keyOf(messages, RULE)], { ask: ask() })] })]),
]

// As many calls as the script has steps, and not one more.
const LIMITED = { budget: { maxModelCalls: STEPS.length } }

describe.each(DRIVERS)("%s", driver => {
  test("the Investigator plans, retrieves, repairs and concludes as with every other model", async () => {
    const scripted = recorded(STEPS)
    const one = await world()
    const expected = await one.harness.investigate([one.job], scripted.gateway, LIMITED)
    expect(expected.results[0]).toMatchObject({ status: "covered", outputs: [{ type: "inferred" }, { type: "review" }] })

    const { gateway, tool } = cliGateway(driver, scripted.turns)
    const two = await world()
    const run = await two.harness.investigate([two.job], gateway, LIMITED)
    expect(run.results).toEqual(expected.results)
    // BeliefLoop alone ran the tools, with the same input and result, and each turn was one model call of the run.
    const isRead = ({ operation }: RecordedCall) => operation.startsWith("read.")
    expect(run.calls.filter(isRead)).not.toEqual([])
    expect(run.calls.filter(isRead)).toEqual(expected.calls.filter(isRead))
    expect(run.calls.filter(({ operation }) => operation === "model.generate")).toHaveLength(scripted.turns.length)
    expect(tool.turns()).toHaveLength(scripted.turns.length)
    expect(run.context.allowance.remaining().modelCalls).toBe(0)
  }, 20_000)

  test("extraction admits what the tool answered", async () => {
    const { gateway } = cliGateway(driver, [outputTurn({ beliefs: [extracted()] })], ActorKind.Provider)
    const core = new SimulatedCore()
    const { ingestion } = ingestionHarness({ lifecycle: core, gateway, store: createMemoryTraceStore() })
    const result = await ingestion.text.deliver({ location: "docs/export.md", version: "v1", mediaType: "text/markdown", coverage: "The export section only.", content: "Exports are written as CSV.\n" })
    expect(result.status).toBe(AdmissionStatus.Admitted)
  })

  test("the Assistant writes its answer piece by piece", async () => {
    const { gateway } = cliGateway(driver, [outputTurn({ ready: true }), { pieces: ["Nothing is ", "recorded."] }], RunKind.Assistant)
    const context = { ...simulatedExecution({ taskId: "assistant:a1", ...as(ActorKind.Agent), budget: ANSWER_BUDGET, trace: new SimulatedTrace() }), actor: { kind: RunKind.Assistant, id: RunKind.Assistant } }
    const pieces: string[] = []
    await createAnswering({ read: new SimulatedRead(new SimulatedCore()), tickets: { search: async () => [], about: async () => [] }, gateway })({ question: "What is the limit?", said: [] }, context, part => void (part.type === "delta" && pieces.push(part.text)))
    expect(pieces.join("")).toBe("Nothing is recorded.")
  })
})

test("a tool that fails in the middle of a judgment ends it, and nothing else answers in its place", async () => {
  const scripted = recorded(STEPS)
  const one = await world()
  await one.harness.investigate([one.job], scripted.gateway)
  const { gateway, tool } = cliGateway("claude-code", [scripted.turns[0]!, { fault: "quota" }, ...scripted.turns.slice(1)])
  const two = await world()
  await expect(two.harness.investigate([two.job], gateway)).rejects.toMatchObject({ code: OperationErrorCode.Unavailable, message: "The limit of the Claude Code account is used up for now" })
  expect(tool.turns()).toHaveLength(2)
})
