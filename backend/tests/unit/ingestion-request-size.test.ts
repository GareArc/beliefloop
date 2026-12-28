// The committed models.yaml, the real gateway and the real Provider against a local HTTP server that plays the vendor.
// The large inputs are artificial. No model is called.
import { beforeEach, expect, test } from "bun:test"
import { ActorKind, AdmissionStatus, OperationErrorCode } from "@beliefloop/contracts"
import { createModels, parseModelConfig } from "../../src/infrastructure/models"
import { createMemoryTraceStore } from "../contract/memory-trace-store"
import { SimulatedCore } from "../doubles/cognitive-core"
import { simulatedExecution, SimulatedTrace } from "../doubles/execution"
import { extracted, ingestionHarness } from "../ingestion-harness"
import { completion, fakeVendor, request, USAGE } from "./models/support"

const DEFAULT_BYTES = 256 * 1024
const PROVIDER_BYTES = 1024 * 1024

const vendor = fakeVendor()
const committed = await Bun.file(new URL("../../models.yaml", import.meta.url)).text()
const yaml = committed.replaceAll("keyEnv: DEEPSEEK_API_KEY", `keyEnv: DEEPSEEK_API_KEY, baseUrl: "${vendor.url}"`)
const models = createModels(parseModelConfig(yaml), { DEEPSEEK_API_KEY: "sk-simulated" })
beforeEach(() => void vendor.received.splice(0))

// A diff of one new file with about `bytes` bytes and a last line of its own.
function diffOf(bytes: number) {
  const line = `+${"x".repeat(95)}`
  const lines = Array.from({ length: Math.floor(bytes / (line.length + 1)) }, () => line)
  const added = [...lines, "+THE LAST LINE"]
  return ["diff --git a/big.txt b/big.txt", "--- /dev/null", "+++ b/big.txt", `@@ -0,0 +1,${added.length} @@`, ...added, ""].join("\n")
}
const signalOf = (diff: string) => ({ repository: "example-app", number: 1, headRevision: "big", coverage: "The complete diff.", diff })
const answered = (...beliefs: object[]) => completion({ content: JSON.stringify({ beliefs }) }, "stop", USAGE)

function setUp() {
  const core = new SimulatedCore()
  const gateway = models.generation(ActorKind.Provider)
  return { core, ...ingestionHarness({ lifecycle: core, gateway, store: createMemoryTraceStore() }) }
}
const sent = () => vendor.received.map(({ body }) => JSON.stringify(body))

test("only Providers may send more than the default, to the same model", () => {
  const { generation, roles } = parseModelConfig(committed)
  expect(generation.maxRequestBytes).toBe(DEFAULT_BYTES)
  expect(Object.keys(roles)).toEqual([ActorKind.Provider])
  expect(roles.provider).toEqual({ ...generation, name: "extraction", maxRequestBytes: PROVIDER_BYTES })
})

test("a pull request over the former limit reaches the model whole and is admitted", async () => {
  const { core, ingestion } = setUp()
  const diff = diffOf(DEFAULT_BYTES + 100_000)
  const last = diff.split("\n").length - 1
  vendor.reply(answered(extracted({ kind: "observed", evidence: [{ lines: `L${last}`, quote: "THE LAST LINE" }] })))
  const result = await ingestion.pullRequest.deliver(signalOf(diff))
  expect(result.status).toBe(AdmissionStatus.Admitted)
  expect(sent()).toHaveLength(1)
  expect(Buffer.byteLength(sent()[0]!)).toBeGreaterThan(DEFAULT_BYTES)
  // Every line, first to last: nothing was clipped.
  const prompt = vendor.received[0]!.body.messages.at(-1).content as string
  expect(diff.split("\n").slice(0, -1).every((line, index) => prompt.includes(`L${index + 1}| ${line}`))).toBe(true)
  expect((await core.snapshot()).watermark).toBe(1)
})

test("a pull request over the Provider limit fails before any call and says both sizes", async () => {
  const { core, ingestion } = setUp()
  const result = await ingestion.pullRequest.deliver(signalOf(diffOf(PROVIDER_BYTES)))
  expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  expect(JSON.stringify(result)).toMatch(/The request has \d+ bytes and the profile allows 1048576/)
  expect(sent()).toEqual([])
  expect((await core.snapshot()).watermark).toBe(0)
})

test("a repair is measured with the source and the earlier answer, and fails when the two are too large", async () => {
  const misquoted = extracted({ kind: "observed", evidence: [{ lines: "L5", quote: "not there" }], reason: "r".repeat(60_000) })
  const { core, ingestion, eventsOf } = setUp()
  // The first request fits. With the first answer in it, the second does not.
  const signal = signalOf(diffOf(910_000))
  vendor.reply(answered(misquoted), answered())
  const result = await ingestion.pullRequest.deliver(signal)
  expect(result).toMatchObject({ status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.InvalidInput } })
  expect(sent()).toHaveLength(1)
  expect((await core.snapshot()).watermark).toBe(0)
  expect((await eventsOf(await ingestion.pullRequest.taskIdOf(signal))).at(-1)).toMatchObject({ name: "run.ended", data: { status: "failed" } })
})

test.each([ActorKind.Investigator, ActorKind.Skeptic, ActorKind.Dream, ActorKind.Distiller])("%s keeps the default limit", async role => {
  const large = { ...request, instructions: "x".repeat(DEFAULT_BYTES) }
  const failure = await models.generation(role).generate(large, simulatedExecution({ taskId: "large", actor: { kind: role, id: role }, trace: new SimulatedTrace() })).catch((error: unknown) => error)
  expect(failure).toMatchObject({ code: OperationErrorCode.InvalidInput })
  expect(String(failure)).toContain("the profile allows 262144")
  expect(sent()).toEqual([])
})
