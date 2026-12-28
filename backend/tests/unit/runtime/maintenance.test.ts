// When Dream looks at what, over a simulated Core and Trace in memory. What it decides is SIMULATED by the tests.
import { expect, test } from "bun:test"
import {
  ActorKind,
  type BeliefRef,
  BeliefState,
  type ExecutionContext,
  type Id,
  type Maintenance,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  TraceEventName,
} from "@beliefloop/contracts"
import type { Dream, MaintenanceOutcome } from "../../../src/modules/dream"
import { createTraceRecorder } from "../../../src/modules/trace"
import { createMaintenance, type MaintenancePolicy } from "../../../src/runtime/maintenance"
import { createRunner } from "../../../src/runtime/runner"
import { ControlledClock } from "../../clock"
import { createMemoryTraceStore } from "../../contract/memory-trace-store"
import { as, draft, prepared } from "../../contract/examples"
import { SimulatedCore } from "../../doubles/cognitive-core"

const POLL_MS = 1_000
const POLICY: MaintenancePolicy = { pollMs: POLL_MS, runs: 10, everyMs: 3_600_000, sample: 2, dependents: 2, retryDelayMs: 10_000 }
const LIMITS = { tokens: 1_000, modelCalls: 2, timeoutMs: 60_000, projectionWaitMs: 10 }
const MODEL = "vendor/m"

type Check = Parameters<Dream["maintain"]>[0]
type Decide = (check: Check, context: ExecutionContext) => Promise<MaintenanceOutcome>
type Pending = { document: string; version: number; operationId: Id; beliefs: BeliefRef[] }

const unchanged: MaintenanceOutcome = { result: "unchanged", reason: "Simulated", operationId: null, retired: [], created: [] }

function setUp(policy: Partial<MaintenancePolicy> = {}) {
  const clock = new ControlledClock()
  const store = createMemoryTraceStore()
  const core = new SimulatedCore()
  const pending: Pending[] = []
  const checks: Check[] = []
  const logged: string[] = []
  const world = { decide: (async () => unchanged) as Decide, sampled: [] as BeliefRef[], acknowledged: [] as string[], losesAcknowledgment: false }

  async function admit(id: string, count = 1): Promise<BeliefRef[]> {
    const capture = prepared(`S-${id}`, "text\n")
    const mutations = Array.from({ length: count }, (_, index) => ({
      type: MutationType.Create,
      draft: draft({ claim: `${id} ${index}`, kind: "asserted", basis: { source_refs: [{ source_id: capture.source.id }], premise_refs: [], reason: "Stated" } }),
    }))
    const result = await core.commit({ operation_id: id, ...as(ActorKind.Provider), causes: [], sources: [capture], mutations }, as(ActorKind.Provider))
    if (result.status !== MutationStatus.Committed) throw new Error(result.status)
    return result.commit.changes.map(({ belief }) => belief)
  }
  async function infer(id: string, premise: BeliefRef): Promise<BeliefRef> {
    const mutation = { type: MutationType.Create, draft: draft({ claim: id, kind: "inferred", basis: { source_refs: [], premise_refs: [premise], reason: "Simulated" } }) }
    const result = await core.commit({ operation_id: id, ...as(ActorKind.Investigator), causes: [], mutations: [mutation] }, as(ActorKind.Investigator))
    if (result.status !== MutationStatus.Committed) throw new Error(result.status)
    return result.commit.changes[0]!.belief
  }
  // Retires these Beliefs, as Dream does.
  async function write(targets: BeliefRef[], { taskId, actor, causes }: ExecutionContext): Promise<MaintenanceOutcome> {
    const mutations = targets.map(target => ({ type: MutationType.Retire, target, reason: "Simulated" }))
    const result = await core.commit({ operation_id: taskId, actor, causes, mutations }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(result.status)
    return { ...unchanged, result: "retired", operationId: taskId, retired: result.commit.changes.map(({ belief }) => belief) }
  }
  const record = (targets: BeliefRef[], { taskId, trace }: ExecutionContext) =>
    trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: taskId, changes: targets.map(target => ({ mutation: { type: MutationType.Retire, target, reason: "Simulated" }, reads: [] })) } })

  const beliefs = async () => (await core.snapshot()).beliefs
  // Another call is another process with the same storage.
  const create = () =>
    createMaintenance({
      runnerFor: () => createRunner({ clock, log: () => {}, graceMs: 10, recorderOf: run => createTraceRecorder({ store, now: () => clock.now() }, run) }),
      traces: store,
      isCharged: () => true,
      dream: { maintain: async (check, context) => (checks.push(structuredClone(check)), world.decide(check, context)) },
      sources: {
        pendingMaintenance: async () => structuredClone(pending),
        async acknowledge({ document, version }) {
          if (world.losesAcknowledgment) throw new OperationError(OperationErrorCode.Unavailable, "Simulated")
          world.acknowledged.push(`${document} ${version}`)
          pending.splice(pending.findIndex(entry => entry.document === document && entry.version === version), 1)
          return true
        },
      },
      catalog: {
        citing: async id => (await beliefs()).filter(({ basis }) => basis.premise_refs.some(ref => ref.belief_id === id)),
        sampleActive: async limit => (await beliefs()).filter(({ id, state }) => state === BeliefState.Active && (world.sampled.length === 0 || world.sampled.some(ref => ref.belief_id === id))).slice(0, limit),
      },
      feed: core,
      monitor: { waitFor: async () => [] },
      clock,
      log: (event, fields = {}) => void logged.push([event, fields.taskId ?? fields.code].filter(Boolean).join(" ")),
      policy: { ...POLICY, ...policy },
      limits: LIMITS,
    })
  // Guidance alone, unless a test wants the sample too.
  const offer = async (document: string, version: number, count = 1) => {
    const operationId = `admit-${document}-${version}`
    const beliefs = await admit(operationId, count)
    pending.push({ document, version, operationId, beliefs })
    return beliefs
  }
  const maintenance = create()
  return { clock, store, core, world, checks, logged, pending, admit, infer, write, record, offer, create, maintenance }
}
type World = ReturnType<typeof setUp>

const guidanceOf = ({ checks }: World) => checks.filter(({ trigger }) => trigger !== "sample").map(({ target }) => target.belief_id)
const spend = async ({ trace }: ExecutionContext, callId: string) => {
  await trace.record({ name: TraceEventName.CallStarted, data: { callId, operation: "model", input: null, model: { model: MODEL, profile: "p", attempt: 1, purpose: null } } })
}
const fail = (code: OperationErrorCode = OperationErrorCode.Unavailable): Decide => async () => {
  throw new OperationError(code, "Simulated")
}

test("an empty Space and a quiet one cost nothing", async () => {
  const { maintenance, checks } = setUp()
  expect(await maintenance.pass()).toEqual([])
  expect(checks).toEqual([])
})

test("a pass checks each Belief of a guidance version once, then a bounded sample, and acknowledges the version", async () => {
  const world = setUp({ sample: 1 })
  const beliefs = await world.offer("rules.md", 2, 3)
  const made = await world.maintenance.pass()
  expect(made.map(({ taskId, trigger, guidance }) => [taskId, trigger, guidance])).toEqual([
    ["maintain-admit-rules.md-2-1", "guidance", { document: "rules.md", version: 2 }],
    ["maintain-admit-rules.md-2-2", "guidance", { document: "rules.md", version: 2 }],
    ["maintain-admit-rules.md-2-3", "guidance", { document: "rules.md", version: 2 }],
    [`maintain-now-${world.clock.now().getTime()}-1`, "sample", null],
  ])
  expect(guidanceOf(world)).toEqual(beliefs.map(({ belief_id }) => belief_id))
  expect(world.world.acknowledged).toEqual(["rules.md 2"])
})

test("a long document is worked off over several passes and acknowledged at its end only", async () => {
  const world = setUp({ runs: 2 })
  await world.offer("rules.md", 1, 5)
  const counts: number[] = []
  while (world.pending.length > 0) {
    await world.maintenance.pass()
    counts.push(guidanceOf(world).length)
  }
  expect(counts).toEqual([2, 4, 5])
})

test("an interrupted acknowledgment repeats no check, also in another process", async () => {
  const world = setUp()
  await world.offer("rules.md", 1, 2)
  world.world.losesAcknowledgment = true
  await expect(world.maintenance.pass()).rejects.toMatchObject({ code: "unavailable" })
  world.world.losesAcknowledgment = false
  await world.create().pass()
  expect(guidanceOf(world)).toHaveLength(2)
  expect(world.world.acknowledged).toEqual(["rules.md 1"])
})

test("a change that was recorded before a crash is written later without another decision", async () => {
  const world = setUp()
  const [target] = (await world.offer("rules.md", 1)) as [BeliefRef]
  world.world.decide = async (_, context) => {
    await world.record([target], context)
    throw new OperationError(OperationErrorCode.Unavailable, "Simulated crash before the commit")
  }
  await world.maintenance.pass()
  expect(world.world.acknowledged).toEqual([])

  world.world.decide = async ({ recorded }, context) => world.write(recorded!.changes.map(({ mutation }) => (mutation as { target: BeliefRef }).target), context)
  world.clock.advance(POLICY.retryDelayMs)
  await world.create().pass()
  const recorded = world.checks.filter(({ trigger }) => trigger === "guidance").map(check => check.recorded as Maintenance | null)
  expect(recorded).toEqual([null, expect.objectContaining({ operationId: "maintain-admit-rules.md-1-1" })])
  expect(world.world.acknowledged).toEqual(["rules.md 1"])
})

test("a failing check waits longer each time, blocks no other one and ends with its model calls", async () => {
  const world = setUp()
  const [broken] = (await world.offer("rules.md", 1, 2)) as [BeliefRef, BeliefRef]
  await world.offer("other.md", 1)
  let calls = 0
  world.world.decide = async ({ target }, context) => {
    if (target.belief_id !== broken.belief_id) return unchanged
    await spend(context, `call-${++calls}`)
    throw new OperationError(OperationErrorCode.MalformedOutput, "Simulated")
  }
  await world.maintenance.pass()
  await world.maintenance.pass()
  const ofBroken = () => world.checks.filter(({ target, trigger }) => trigger === "guidance" && target.belief_id === broken.belief_id).length
  expect(ofBroken()).toBe(1)
  expect(world.world.acknowledged).toEqual(["other.md 1"])
  for (let hour = 0; hour < 5; hour += 1) {
    world.clock.advance(3_600_000)
    await world.create().pass()
  }
  // Two model calls are all that the task may ever use.
  expect(ofBroken()).toBe(2)
  expect(world.pending.map(({ document }) => document)).toEqual(["rules.md"])
  expect(world.logged.filter(line => line === "maintenance_given_up maintain-admit-rules.md-1-1").length).toBeGreaterThan(0)
})

test("a failure that no retry cures is not tried again, and an outage without a model call is", async () => {
  const world = setUp()
  await world.offer("rules.md", 1)
  world.world.decide = fail()
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await world.maintenance.pass()
    world.clock.advance(POLICY.retryDelayMs * 64)
  }
  expect(guidanceOf(world)).toHaveLength(5)
  world.world.decide = fail(OperationErrorCode.InvalidInput)
  await world.maintenance.pass()
  world.clock.advance(POLICY.retryDelayMs * 64)
  world.world.decide = async () => unchanged
  await world.maintenance.pass()
  expect(guidanceOf(world)).toHaveLength(6)
})

test("a wrong model configuration stops maintenance until the restart and counts against no task", async () => {
  const world = setUp()
  await world.offer("rules.md", 1, 3)
  world.world.decide = fail(OperationErrorCode.Misconfigured)
  await world.maintenance.pass()
  await world.maintenance.pass()
  expect(world.checks).toHaveLength(1)
  world.world.decide = async () => unchanged
  await world.create().pass()
  expect(world.world.acknowledged).toEqual(["rules.md 1"])
})

test("only direct dependents of what was retired are looked at, and theirs only if one goes too", async () => {
  const world = setUp({ sample: 0, dependents: 5 })
  const [rule] = (await world.admit("rule")) as [BeliefRef]
  const [other] = (await world.admit("other")) as [BeliefRef]
  const goes = await world.infer("goes", rule)
  const stays = await world.infer("stays", rule)
  const second = await world.infer("second", goes)
  await world.infer("behind-stays", stays)
  await world.infer("unrelated", other)
  const [target] = (await world.offer("rules.md", 2)) as [BeliefRef]
  world.world.decide = async (check, context) => {
    if (check.target.belief_id === target.belief_id) return world.write([rule], context)
    return check.target.belief_id === goes.belief_id ? world.write([goes], context) : unchanged
  }
  const made = await world.maintenance.pass()
  const first = "maintain-admit-rules.md-2-1"
  expect(new Map(made.map(({ taskId, trigger, outcome }) => [taskId, `${trigger} ${outcome!.result}`]))).toEqual(
    new Map([
      [first, "guidance retired"],
      [`recheck-${first}-${goes.belief_id}`, "dependent retired"],
      [`recheck-recheck-${first}-${goes.belief_id}-${second.belief_id}`, "dependent unchanged"],
      [`recheck-${first}-${stays.belief_id}`, "dependent unchanged"],
    ]),
  )
  expect(world.world.acknowledged).toEqual(["rules.md 2"])
})

test("a merge starts no check of what rests on it, and the number of dependents is bounded", async () => {
  const world = setUp({ sample: 0 })
  const [rule] = (await world.admit("rule")) as [BeliefRef]
  for (const id of ["a", "b", "c", "d"]) await world.infer(id, rule)
  const [target] = (await world.offer("rules.md", 2)) as [BeliefRef]
  world.world.decide = async (check, context) => (check.target.belief_id === target.belief_id ? { ...(await world.write([rule], context)), result: "consolidated" } : unchanged)
  expect(await world.maintenance.pass()).toHaveLength(1)

  const [again] = (await world.offer("rules.md", 3)) as [BeliefRef]
  world.world.decide = async (check, context) => (check.target.belief_id === again.belief_id ? world.write([target], context) : unchanged)
  for (const id of ["e", "f", "g"]) await world.infer(id, target)
  expect(await world.maintenance.pass()).toHaveLength(1 + POLICY.dependents)
})

test("the timer takes one sample per period, and a restart in the same period takes no other one", async () => {
  const world = setUp()
  const [one, two, three] = (await world.admit("rules", 3)) as [BeliefRef, BeliefRef, BeliefRef]
  world.world.sampled = [one, two]
  const settled = async (count: number) => {
    while (world.logged.filter(line => line.startsWith("maintenance_settled")).length < count) await Bun.sleep(1)
  }
  world.maintenance.start()
  await settled(2)
  for (let tick = 0; tick < 3; tick += 1) {
    await world.clock.untilWaitingFor(POLL_MS)
    world.clock.advance(POLL_MS)
    await Bun.sleep(1)
  }
  await world.maintenance.stop()
  expect(world.checks.map(({ target }) => target)).toEqual([one, two])

  world.world.sampled = [three]
  const restarted = world.create()
  restarted.start()
  await Bun.sleep(5)
  expect(world.checks).toHaveLength(2)
  world.clock.advance(POLICY.everyMs)
  await settled(3)
  await restarted.stop()
  // A Belief can come up again in a later period, and nobody keeps account of it.
  expect(world.checks.at(-1)).toMatchObject({ target: three, trigger: "sample" })
  expect(world.clock.waiting).toBe(0)
})

test("a stop cancels the running check, and passes never overlap", async () => {
  const world = setUp()
  await world.offer("rules.md", 1, 2)
  let inside = 0
  let most = 0
  const started = Promise.withResolvers<void>()
  world.world.decide = async (_, { signal }) => {
    most = Math.max(most, ++inside)
    started.resolve()
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))
    inside -= 1
    signal.throwIfAborted()
    return unchanged
  }
  const passes = [world.maintenance.pass(), world.maintenance.pass()]
  await started.promise
  await world.maintenance.stop()
  expect(await Promise.all(passes)).toEqual([[], []])
  expect({ most, checks: world.checks.length }).toEqual({ most: 1, checks: 1 })

  // The stop was no failure of the check, so the next process goes on at once.
  world.world.decide = async () => unchanged
  await world.create().pass()
  expect(world.world.acknowledged).toEqual(["rules.md 1"])
})
