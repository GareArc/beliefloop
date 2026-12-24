import { afterEach, expect, test } from "bun:test"
import { ActorKind, type JsonValue, OperationErrorCode, TraceEventName } from "../../contracts"
import { createDispatchStore } from "../../src/infrastructure/postgres/dispatch-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { allowanceOf, createCallAdmission, historyOf } from "../../src/runtime/budget"
import { as } from "../contract/examples"
import { storeTask } from "./dispatch-support"
import { createMigratedDatabase } from "./support"

// Item 5 of the second T06 review. The first run of a task may spend 7 calls and spends 4. Its retry starts with the 3
// that are left. Neither the clock that stamped the retry nor the order of the run IDs may make those 3 the limit of the
// task, or admission subtracts the 4 spent calls from 3 and refuses every call that is still allowed.

const PAID = "vendor/m"
const isCharged = (model: string) => model === PAID
const TOKENS = 1_000
const USED = { inputTokens: 30, cachedInputTokens: null, outputTokens: 20, reasoningTokens: null, totalTokens: 50 }

let drops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const drop of drops.reverse()) await drop()
  drops = []
})

const at = (second: number) => new Date(Date.UTC(2026, 11, 21, 12, 0, second)).toISOString()

// Run IDs that sort the wrong way round: the retry's comes first.
const ORIGINAL = "ffffffff-0000-4000-8000-000000000000"
const RETRY = "00000000-0000-4000-8000-000000000000"

async function arrangeRetry({ originalAt, retryAt }: { originalAt: string; retryAt: string }) {
  const { database, drop } = await createMigratedDatabase()
  drops.push(drop)
  const store = createDispatchStore(database)
  const traces = createPostgresTraceStore(database)
  const unit = { seeds: [{ belief_id: "B-1", revision: 1 }], minWatermark: 1 }
  await storeTask(database, { taskId: "task-1", unit, causes: ["evidence"] }, new Date(at(0)))
  const { claim } = (await store.claim({ now: new Date(at(0)), leaseEnd: new Date(at(59)) }))!
  const holder = store.tracesOf({ taskId: "task-1", claim }, createCallAdmission(isCharged))

  const event = (timestamp: string, name: string, data: JsonValue) => ({ timestamp, name, links: [], data })
  const begin = (runId: string, timestamp: string, budget: { maxTokens: number; maxModelCalls: number }, causes = ["evidence"]) => {
    const invocation = { taskId: "task-1", causes, ...as(ActorKind.Investigator), budget: { ...budget, timeoutMs: 1 } }
    return traces.append({ runId, taskId: "task-1" }, event(timestamp, TraceEventName.RunStarted, { invocation }))
  }
  const model = { model: PAID, profile: "any", attempt: 1, purpose: null }
  // A paid call through the admission, ended with its usage.
  const call = async (runId: string, callId: string, timestamp: string) => {
    const run = { runId, taskId: "task-1" }
    await holder.append(run, event(timestamp, TraceEventName.CallStarted, { callId, operation: "model", input: null, model }))
    const charge = { model: PAID, usage: USED }
    await traces.append(run, event(timestamp, TraceEventName.CallEnded, { callId, output: null, failure: null, model: charge }))
  }

  await begin(ORIGINAL, originalAt, { maxTokens: TOKENS, maxModelCalls: 7 })
  for (const callId of ["1", "2", "3", "4"]) await call(ORIGINAL, callId, originalAt)
  // What the retry was given, as `resume` computes it.
  const left = allowanceOf(await historyOf(traces, "task-1"), isCharged)!.left
  expect(left).toEqual({ maxModelCalls: 3, maxTokens: TOKENS - 4 * USED.totalTokens })
  await begin(RETRY, retryAt, left)
  // A later `run.started` in a run does not start it. The Runner keeps roles from writing one, and it counts for nothing.
  await begin(RETRY, retryAt, { maxTokens: 99_999, maxModelCalls: 99 }, ["forged"])
  return { traces, call, allowance: async () => allowanceOf(await historyOf(traces, "task-1"), isCharged)! }
}

test.each([
  ["a retry whose clock is behind the original attempt", { originalAt: at(30), retryAt: at(10) }],
  ["identical timestamps with the retry's run ID first", { originalAt: at(30), retryAt: at(30) }],
])("%s still allows exactly the 3 calls that are left, and counts the tokens of all 7", async (_, times) => {
  const { traces, call, allowance } = await arrangeRetry(times)
  // The trace store puts the retry first, which is what used to make its allowance the limit of the task.
  expect(await traces.runsOf("task-1")).toEqual([RETRY, ORIGINAL])

  const before = await allowance()
  expect(before.original).toMatchObject({ causes: ["evidence"], actor: { kind: ActorKind.Investigator } })
  expect(before.original.budget).toMatchObject({ maxModelCalls: 7, maxTokens: TOKENS })
  expect(before.left).toEqual({ maxModelCalls: 3, maxTokens: TOKENS - 4 * USED.totalTokens })

  for (const callId of ["5", "6", "7"]) await call(RETRY, callId, times.retryAt)
  await expect(call(RETRY, "8", times.retryAt)).rejects.toMatchObject({ code: OperationErrorCode.BudgetExhausted })

  // A recovery after the last call still finds the original actor and causes, with nothing left to spend.
  const after = await allowance()
  expect(after.original).toMatchObject({ causes: ["evidence"], budget: { maxModelCalls: 7, maxTokens: TOKENS } })
  expect(after.left).toEqual({ maxModelCalls: 0, maxTokens: TOKENS - 7 * USED.totalTokens })
})
