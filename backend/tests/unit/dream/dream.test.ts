// M5's Dream over a simulated Core, simulated reads and a scripted model. The answers are SIMULATED, so these tests show
// what code allows and builds, not cognition.
import { expect, test } from "bun:test"
import {
  ActorKind,
  type BeliefDraft,
  type BeliefRef,
  type Maintenance,
  type ModelMessage,
  MutationStatus,
  MutationType,
  OperationErrorCode,
  ReadStatus,
  type Source,
  TraceEventName,
} from "@beliefloop/contracts"
import { createDream, type MaintenanceTrigger } from "../../../src/modules/dream"
import { as, draft, prepared } from "../../contract/examples"
import { SimulatedCore } from "../../doubles/cognitive-core"
import { SimulatedRead } from "../../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution } from "../../doubles/execution"
import { ScriptedModel, type ScriptedStep } from "../../doubles/model"
import { keyOf, recordsIn } from "../../investigation-harness"

const DREAM = as(ActorKind.Dream)
const OLD = "Uploads may be 100 MB at most"
const NEW = "Uploads may be 200 MB at most"

type Line = Partial<BeliefDraft> & { claim: string; line?: string }

function setUp() {
  const core = new SimulatedCore()
  const read = new SimulatedRead(core)
  const trace = new SimulatedTrace()
  let task = 0

  async function admit(id: string, origin: Source["origin"], lines: Line[]): Promise<BeliefRef[]> {
    const capture = prepared(`S-${id}`, lines.map(({ claim, line = claim }) => `${line}\n`).join(""), { origin })
    const mutations = lines.map(({ line: _, ...fields }, index) => ({
      type: MutationType.Create,
      draft: draft({ subject: "Uploads", aspect: "Size", scope: "All uploads", kind: "asserted", basis: { source_refs: [{ source_id: capture.source.id, locator: `L${index + 1}` }], premise_refs: [], reason: "Stated" }, ...fields }),
    }))
    const result = await core.commit({ operation_id: `admit-${id}`, ...as(ActorKind.Provider), causes: [], sources: [capture], mutations }, as(ActorKind.Provider))
    if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
    return result.commit.changes.map(({ belief }) => belief)
  }
  async function infer(id: string, premises: BeliefRef[], fields: Partial<BeliefDraft> = {}): Promise<BeliefRef> {
    const basis = { source_refs: [], premise_refs: premises, reason: `Reason of ${id}` }
    const mutation = { type: MutationType.Create, draft: draft({ subject: "Uploads", aspect: "Import path", claim: "Imports ignore the upload limit", scope: "The import job", kind: "inferred", basis, ...fields }) }
    const result = await core.commit({ operation_id: `infer-${id}`, ...as(ActorKind.Investigator), causes: [], mutations: [mutation] }, as(ActorKind.Investigator))
    if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
    return result.commit.changes[0]!.belief
  }
  async function retire(target: BeliefRef, replacement?: BeliefRef) {
    const mutation = { type: MutationType.Retire, target, reason: "Withdrawn", ...(replacement && { replacement: { ref: replacement } }) }
    const result = await core.commit({ operation_id: `retire-${target.belief_id}`, ...DREAM, causes: [], mutations: [mutation] }, DREAM)
    if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
  }
  async function maintain(target: BeliefRef, steps: ScriptedStep[], options: { taskId?: string; trigger?: MaintenanceTrigger; recorded?: Maintenance; before?: () => Promise<unknown> } = {}) {
    const { taskId = `maintain-${++task}`, trigger = "sample", recorded = null, before = async () => {} } = options
    const context = simulatedExecution({ taskId, ...DREAM, trace, budget: { maxTokens: 40_000 } })
    const lifecycle: Pick<SimulatedCore, "commit"> = { commit: async (...input) => (await before(), core.commit(...input)) }
    const outcome = await createDream({ read, lifecycle, gateway: new ScriptedModel(steps) }).maintain({ target, trigger, recorded }, context)
    const events = trace.eventsOf(context.runId)
    return { outcome, events, recorded: events.find(({ name }) => name === TraceEventName.MaintenanceRecorded)?.data as Maintenance | undefined }
  }
  const beliefOf = async (ref: BeliefRef) => {
    const found = await core.get(ref)
    if (found.status !== ReadStatus.Ok) throw new Error("not found")
    return found.value
  }
  const stateOf = async (ref: BeliefRef) => (await beliefOf(ref)).state
  return { core, read, admit, infer, retire, maintain, beliefOf, stateOf }
}

const answering = (write: (messages: ModelMessage[]) => object): ScriptedStep => ({ output: (messages: ModelMessage[]) => ({ rationale: "Simulated", ...write(messages) }) })
const nothing = answering(() => ({}))
const retiring = (record: string, by: string, overrides: object = {}) =>
  answering(messages => ({
    retire: [{ record: keyOf(messages, record), by: keyOf(messages, by), because: "new_version", scope: "same", reason: "The limit was raised", ...overrides }],
  }))

const guide = (version: string) => ({ location: "uploads.md", version })

async function twoVersions(old: Partial<Line> = {}, next: Partial<Line> = {}) {
  const world = setUp()
  const [older] = (await world.admit("v1", guide("1"), [{ claim: OLD, ...old }])) as [BeliefRef]
  const [newer] = (await world.admit("v2", guide("2"), [{ claim: NEW, ...next }])) as [BeliefRef]
  return { ...world, older, newer }
}

test("a new version of a document retires the rule that it states anew, and the old record stays readable", async () => {
  const { older, newer, maintain, beliefOf } = await twoVersions()
  const { outcome, recorded } = await maintain(newer, [retiring(OLD, NEW)], { trigger: "guidance" })
  expect(outcome).toEqual({ result: "retired", reason: "The limit was raised", operationId: "maintain-1", retired: [older], created: [] })
  expect(recorded).toMatchObject({ operationId: "maintain-1", changes: [{ mutation: { type: "retire", target: older, replacement: { ref: newer } } }] })
  expect(recorded!.changes[0]!.reads.length).toBeGreaterThanOrEqual(3)
  expect(await beliefOf(older)).toMatchObject({ claim: OLD, scope: "All uploads", state: "retired", retirement: { reason: "The limit was raised", replaced_by: newer } })
})

test("the older rule is shown even if many conclusions about it rank higher", async () => {
  const { older, newer, infer, maintain, stateOf } = await twoVersions({ claim: "Large files are refused", aspect: "Threshold" })
  for (let index = 0; index < 12; index++) await infer(`gap-${index}`, [older, newer], { subject: "Uploads", aspect: "Size", claim: `${NEW}, conclusion ${index}`, scope: "All uploads" })
  const { outcome } = await maintain(newer, [retiring("Large files are refused", NEW)], { trigger: "guidance" })
  expect(outcome).toMatchObject({ result: "retired" })
  expect(await stateOf(older)).toBe("retired")
})

test("doubt changes nothing, and a check without anything to compare asks no model", async () => {
  const { older, newer, maintain, stateOf } = await twoVersions()
  expect((await maintain(newer, [nothing])).outcome).toEqual({ result: "unchanged", reason: "Simulated", operationId: null, retired: [], created: [] })
  expect(await stateOf(older)).toBe("active")

  const alone = setUp()
  const [only] = (await alone.admit("v1", guide("1"), [{ claim: OLD }, { claim: "Uploads are scanned", aspect: "Scan" }])) as [BeliefRef]
  expect((await alone.maintain(only, [])).outcome).toMatchObject({ result: "unchanged" })
})

// One refused proposal and the same one again as the repair.
async function refused(world: Awaited<ReturnType<typeof twoVersions>>, target: BeliefRef, step: () => ScriptedStep) {
  const { outcome, recorded } = await world.maintain(target, [step(), step()])
  expect(recorded).toBeUndefined()
  expect(outcome).toMatchObject({ result: "unchanged", operationId: null })
  expect([await world.stateOf(world.older), await world.stateOf(world.newer)]).toEqual(["active", "active"])
  return outcome.reason
}

test("a narrower, a wider or an unclear new rule leaves the old one in force", async () => {
  for (const scope of ["narrower", "wider", "different", "unclear", undefined]) {
    const world = await twoVersions()
    expect(await refused(world, world.newer, () => retiring(OLD, NEW, { scope }))).toContain("scope")
  }
})

test("neither an observation nor a rule replaces the other", async () => {
  const observed = await twoVersions({}, { kind: "observed" })
  expect(await refused(observed, observed.newer, () => retiring(OLD, NEW))).toContain("Neither replaces the other")
  const rule = await twoVersions({ kind: "observed" })
  expect(await refused(rule, rule.newer, () => retiring(OLD, NEW, { because: "stated", quote: NEW }))).toContain("Neither replaces the other")
  const contradicted = await twoVersions()
  expect(await refused(contradicted, contradicted.newer, () => retiring(OLD, NEW, { because: "contradicted" }))).toContain('needs "new_version" or "stated"')
})

test("an earlier version never replaces a later one, whichever was admitted first", async () => {
  const world = setUp()
  const [newer] = (await world.admit("v2", guide("10"), [{ claim: NEW }])) as [BeliefRef]
  const [older] = (await world.admit("v1", guide("9"), [{ claim: OLD }])) as [BeliefRef]
  const both = { ...world, newer, older }
  expect(await refused(both, older, () => retiring(NEW, OLD))).toContain("does not come from a later version")
  expect(await refused(both, older, () => retiring(NEW, OLD, { because: "stated", quote: OLD }))).toContain("is older than")
  expect((await world.maintain(older, [retiring(OLD, NEW)])).outcome).toMatchObject({ result: "retired", retired: [older] })
})

test("another source has to say in its own words that it replaces a rule", async () => {
  const world = setUp()
  const [older] = (await world.admit("v1", guide("1"), [{ claim: OLD }])) as [BeliefRef]
  const [newer] = (await world.admit("talk", { location: "human-signal/T-1" }, [{ claim: NEW, line: "The 100 MB limit no longer applies, uploads may be 200 MB at most" }])) as [BeliefRef]
  const both = { ...world, older, newer }
  expect(await refused(both, newer, () => retiring(OLD, NEW))).toContain("does not come from a later version")
  for (const quote of [null, "200 MB", "The old limit was dropped"]) {
    expect(await refused(both, newer, () => retiring(OLD, NEW, { because: "stated", quote }))).toContain("does not hold exact words")
  }
  const stated = retiring(OLD, NEW, { because: "stated", quote: "the 100 MB limit  no longer applies" })
  const { outcome } = await world.maintain(newer, [stated])
  expect(outcome).toMatchObject({ result: "retired", reason: 'The limit was raised. It says: "the 100 MB limit  no longer applies"' })
})

test("only the checked record or one that it replaced is retired, and only records that were shown", async () => {
  const world = await twoVersions()
  const [third] = (await world.admit("other", { location: "other.md", version: "1" }, [{ claim: "Uploads are kept for a year" }])) as [BeliefRef]
  expect(await refused(world, third, () => retiring(OLD, NEW))).toContain("only S1 can be withdrawn")
  expect(await refused(world, world.newer, () => answering(() => ({ retire: [{ record: "B9", by: "S1", because: "new_version", scope: "same", reason: "Invented" }] })))).toContain("no current record")
})

test("one repair can correct an answer, and an answer that stays unusable fails the attempt", async () => {
  const { older, newer, maintain } = await twoVersions()
  await expect(maintain(newer, [{ error: OperationErrorCode.MalformedOutput }, { error: OperationErrorCode.MalformedOutput }])).rejects.toMatchObject({ code: "malformed_output" })
  expect((await maintain(newer, [{ error: OperationErrorCode.Refused }])).outcome).toMatchObject({ result: "unchanged" })
  expect((await maintain(newer, [retiring(OLD, NEW, { scope: "narrower" }), retiring(OLD, NEW)])).outcome).toMatchObject({ retired: [older] })
})

test("equivalent inferences become one with the evidence of all, and merging again creates nothing", async () => {
  const { older, newer, infer, maintain, beliefOf, stateOf } = await twoVersions()
  const first = await infer("one", [older], { claim: "Imports ignore the upload limit", confidence: "high" })
  const second = await infer("two", [newer], { claim: "The upload limit is not applied to imports", confidence: "medium" })
  const merging = (other: string, overrides: object = {}) =>
    answering(messages => ({ merge: { with: [keyOf(messages, other)], scope: "same", wording_of: "S1", reason: "Both say it", ...overrides } }))
  const { outcome } = await maintain(first, [merging("The upload limit is not applied")])
  expect(outcome).toMatchObject({ result: "consolidated", retired: [first, second], created: { length: 1 } })
  const [one] = outcome.created as [BeliefRef]
  expect(await beliefOf(one)).toMatchObject({
    kind: "inferred",
    claim: "Imports ignore the upload limit",
    scope: "The import job",
    confidence: "medium",
    basis: { premise_refs: [older, newer], reason: "Reason of one Reason of two" },
  })
  expect(await beliefOf(second)).toMatchObject({ claim: "The upload limit is not applied to imports", state: "retired", retirement: { replaced_by: one } })

  // The same inference again adds no evidence, so it gives way to the one that is there.
  const again = await infer("three", [older], { claim: "Imports pass the upload limit by" })
  const next = await maintain(again, [merging("Imports ignore the upload limit")])
  expect(next.outcome).toMatchObject({ result: "consolidated", retired: [again], created: [] })
  expect(await stateOf(one)).toBe("active")
})

test("inferences of different scope, a chain of them and factual records are never merged", async () => {
  const world = await twoVersions()
  const first = await world.infer("one", [world.older])
  await world.infer("two", [world.newer], { claim: "Imports ignore the upload limit too", scope: "The export job" })
  await world.infer("three", [first], { claim: "Because imports ignore the upload limit, they are slow" })
  const merge = (other: string, overrides: object = {}) => () =>
    answering(messages => ({ merge: { with: [keyOf(messages, other)], scope: "same", wording_of: "S1", reason: "Alike", ...overrides } }))
  expect(await refused(world, first, merge("Imports ignore the upload limit too", { scope: "different" }))).toContain("same scope")
  expect(await refused(world, first, merge("Because imports ignore"))).toContain("rests on another one")
  expect(await refused(world, first, merge(NEW))).toContain("only current inferred records")
})

test("an inference is retired or corrected once its premise is gone, and the correction keeps its scope", async () => {
  const world = await twoVersions()
  const { older, newer, infer, retire, maintain, beliefOf, stateOf } = world
  const kept = await infer("kept", [older], { claim: "Imports skip the check of the limit" })
  const lost = (overrides: object = {}) => answering(() => ({ retire: [{ record: "S1", because: "lost_premise", reason: "The rule is gone", ...overrides }] }))
  expect(await refused(world, kept, lost)).toContain("no record that S1 rests on was withdrawn")
  await retire(older, newer)

  // The withdrawn premise is shown with its reason and with what replaced it.
  let shown: Record<string, any>[] = []
  await maintain(kept, [answering(messages => ((shown = recordsIn(messages)), {}))], { trigger: "dependent" })
  expect(shown.map(({ claim, retired_because }) => [claim, retired_because])).toEqual(expect.arrayContaining([[OLD, "Withdrawn"], [NEW, undefined]]))
  expect(await stateOf(kept)).toBe("active")

  const correction = (messages: ModelMessage[]) => ({ claim: "Imports skip the new limit", evidence: [keyOf(messages, NEW)], reason: "The new rule stands" })
  const { outcome } = await maintain(kept, [answering(messages => ({ retire: [{ record: "S1", because: "lost_premise", reason: "The rule is gone", correction: correction(messages) }] }))])
  expect(outcome).toMatchObject({ result: "retired", retired: [kept], created: { length: 1 } })
  expect(await beliefOf(outcome.created[0]!)).toMatchObject({ kind: "inferred", claim: "Imports skip the new limit", scope: "The import job", aspect: "Import path", basis: { premise_refs: [newer] } })
})

test("an inference is refuted by a record that it was not drawn from", async () => {
  const { newer, admit, infer, maintain } = await twoVersions()
  const wrong = await infer("wrong", [newer])
  const FIX = "The import job applies the upload limit now"
  await admit("fix", { location: "repo/pull/9", version: "abc" }, [{ claim: FIX, kind: "observed" }])
  const refuting = (by: string) => retiring("Imports ignore the upload limit", by, { because: "contradicted" })
  expect((await maintain(wrong, [refuting(NEW), refuting(NEW)])).outcome).toMatchObject({ result: "unchanged" })
  expect((await maintain(wrong, [refuting(FIX)])).outcome).toMatchObject({ result: "retired", retired: [wrong] })
})

test("a record that moves before the write is not touched, and a target that is retired costs nothing", async () => {
  const { older, newer, retire, maintain, beliefOf } = await twoVersions()
  const { outcome, recorded } = await maintain(newer, [retiring(OLD, NEW)], { before: () => retire(older) })
  expect(outcome).toMatchObject({ result: "skipped", operationId: null, retired: [] })
  expect(recorded).toBeDefined()
  expect(await beliefOf(older)).toMatchObject({ state: "retired", retirement: { reason: "Withdrawn" } })
  expect((await maintain(older, [])).outcome).toMatchObject({ result: "unchanged", reason: "It is no longer Active." })
})

test("a merge that comes too late for one of its records creates nothing", async () => {
  const { core, older, newer, infer, retire, maintain, beliefOf, stateOf } = await twoVersions()
  const first = await infer("one", [older])
  const second = await infer("two", [newer], { claim: "The upload limit is not applied to imports" })
  const merging = answering(messages => ({ merge: { with: [keyOf(messages, "The upload limit is not applied")], scope: "same", wording_of: "S1", reason: "Both say it" } }))
  const { outcome } = await maintain(first, [merging], { before: () => retire(second) })
  expect(outcome).toMatchObject({ result: "skipped", operationId: null, retired: [], created: [] })
  expect(await stateOf(first)).toBe("active")
  expect(await beliefOf(second)).toMatchObject({ retirement: { reason: "Withdrawn" } })
  expect((await core.snapshot()).beliefs).toHaveLength(4)
})

test("a decision that was recorded before somebody else retired the record changes nothing any more", async () => {
  const { core, older, newer, retire, maintain, beliefOf } = await twoVersions()
  await retire(older)
  const before = await core.snapshot()
  const changes = [{ mutation: { type: MutationType.Retire, target: older, reason: "Raised", replacement: { ref: newer } }, reads: [] }]
  const { outcome } = await maintain(newer, [], { taskId: "late", recorded: { operationId: "late", changes } })
  expect(outcome).toMatchObject({ result: "skipped", operationId: null, retired: [], created: [] })
  expect(await core.snapshot()).toEqual(before)
  expect((await beliefOf(older)).retirement).toMatchObject({ reason: "Withdrawn" })
  expect((await beliefOf(older)).retirement).not.toHaveProperty("replaced_by")
})

test("a recorded change is submitted as it is, without a model, and once however often it is repeated", async () => {
  const { core, older, newer, maintain } = await twoVersions()
  const changes = [{ mutation: { type: MutationType.Retire, target: older, reason: "Raised", replacement: { ref: newer } }, reads: [] }]
  const { outcome, events } = await maintain(newer, [], { recorded: { operationId: "maintain-1", changes } })
  expect(outcome).toMatchObject({ result: "retired", reason: "Raised", operationId: "maintain-1" })
  expect(events.some(({ name }) => name === TraceEventName.MaintenanceRecorded)).toBe(false)
  const after = await core.snapshot()
  expect((await maintain(newer, [], { taskId: "maintain-1", recorded: { operationId: "maintain-1", changes } })).outcome).toEqual(outcome)
  expect(await core.snapshot()).toEqual(after)
})

test("a search that cannot answer is no reason to say that nothing was found", async () => {
  const { newer, read, maintain } = await twoVersions()
  read.unavailable = true
  await expect(maintain(newer, [])).rejects.toMatchObject({ code: "unavailable" })
})
