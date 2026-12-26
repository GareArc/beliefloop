import { afterAll, beforeAll, expect, test } from "bun:test"
import { type Belief, BeliefKind, BeliefState } from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import type { BeliefCatalog, RestingQuery } from "../../src/modules/cognitive-core"
import { belief, prepared, retired } from "../contract/examples"
import { entryOf } from "./canonical"
import { createMigratedDatabase } from "./support"

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
let catalog: BeliefCatalog
let record: (...beliefs: Belief[]) => Promise<void>

const ids = (beliefs: Belief[]) => beliefs.map(({ id }) => id)
const basis = (sources: string[], premises: string[] = []) => ({
  source_refs: sources.map(source => {
    const [source_id, locator] = source.split(" ")
    return { source_id: source_id!, ...(locator && { locator }) }
  }),
  premise_refs: premises.map(belief_id => ({ belief_id })),
  reason: "It says so",
})
const all = { limit: 50, offset: 0 }

beforeAll(async () => {
  migrated = await createMigratedDatabase()
  const stores = createCanonicalStores(migrated.database)
  catalog = stores.catalog
  record = (...beliefs) =>
    stores.unitOfWork.write(async ({ nextWatermark, sources, log }) => {
      if (nextWatermark === 1) await sources.add([prepared("S-1", "one\ntwo\n"), prepared("S-2", "three\n")])
      await log.append({ ...entryOf(nextWatermark, beliefs), requestFingerprint: "request" })
    })
  const code = belief({ id: "CODE", claim: "Ünusual default: 50% of_pages\\public", basis: basis(["S-1 L1", "S-2"]) })
  const rule = belief({ id: "RULE", kind: BeliefKind.Asserted, claim: "Pages are private", scope: "All editions", basis: basis(["S-1 L2"]) })
  const guess = belief({ id: "GUESS", kind: BeliefKind.Inferred, claim: "They conflict", basis: basis([], ["CODE", "RULE"]) })
  await record(code, rule)
  await record(guess)
  await record(belief({ ...rule, id: "NEW", claim: "Pages are private by default" }), retired(rule, { reason: "A later statement", replaced_by: { belief_id: "NEW" } }))
  await record(belief({ id: "LAST", claim: "The last one", basis: basis(["S-1", "S-2"]) }))
})
afterAll(() => migrated.drop())

test("lists the last created or retired first, and counts them whatever state and kind are asked for", async () => {
  const counts = { active: { observed: 2, asserted: 1, inferred: 1 }, retired: { observed: 0, asserted: 1, inferred: 0 } }
  const whole = await catalog.list(all)
  expect({ ...whole, beliefs: ids(whole.beliefs) }).toEqual({ beliefs: ["LAST", "RULE", "NEW", "GUESS", "CODE"], total: 5, counts })
  const archive = await catalog.list({ ...all, state: BeliefState.Retired })
  expect({ ...archive, beliefs: ids(archive.beliefs) }).toEqual({ beliefs: ["RULE"], total: 1, counts })
  const observed = await catalog.list({ state: BeliefState.Active, kind: BeliefKind.Observed, limit: 1, offset: 1 })
  expect({ ...observed, beliefs: ids(observed.beliefs) }).toEqual({ beliefs: ["CODE"], total: 2, counts })
})

test("searches every word in the claim, subject, aspect and scope, without case and without wildcards", async () => {
  const found = async (text: string) => ids((await catalog.list({ ...all, text })).beliefs)
  expect(await found("PRIVATE editions")).toEqual(["RULE", "NEW"])
  expect(await found("ünusual 50% of_pages\\public")).toEqual(["CODE"])
  expect(await found("5_%")).toEqual([])
  expect((await catalog.list({ ...all, text: "private" })).counts).toMatchObject({ active: { asserted: 1 }, retired: { asserted: 1 } })
})

test("follows direct citations, and never through an inference", async () => {
  expect(ids((await catalog.list({ ...all, sourceId: "S-2" })).beliefs)).toEqual(["LAST", "CODE"])
  // Any of several captures, each Belief once, with counts of the same ones.
  expect(ids((await catalog.list({ ...all, sourceIds: ["S-2", "S-unknown"] })).beliefs)).toEqual(["LAST", "CODE"])
  const both = await catalog.list({ ...all, limit: 2, offset: 1, sourceIds: ["S-2", "S-1"] })
  expect({ ...both, beliefs: ids(both.beliefs) }).toMatchObject({ beliefs: ["RULE", "NEW"], total: 4, counts: { active: { observed: 2, asserted: 1, inferred: 0 }, retired: { asserted: 1 } } })
  expect(await catalog.list({ ...all, sourceIds: [] })).toMatchObject({ beliefs: [], total: 0 })
  expect((await catalog.citationsOf("S-2")).map(({ ref, belief }) => [ref, belief.id])).toEqual([
    [{ source_id: "S-2" }, "LAST"],
    [{ source_id: "S-2" }, "CODE"],
  ])
  // RULE still cites it after its retirement.
  expect((await catalog.citationsOf("S-1")).map(({ ref: { locator }, belief: { id } }) => [id, locator])).toEqual([
    ["LAST", undefined],
    ["RULE", "L2"],
    ["NEW", "L2"],
    ["CODE", "L1"],
  ])
  expect(ids(await catalog.citing("RULE"))).toEqual(["GUESS"])
  expect(ids(await catalog.citing("GUESS"))).toEqual([])
  expect(ids(await catalog.replacedBy("NEW"))).toEqual(["RULE"])
  expect(ids(await catalog.replacedBy("RULE"))).toEqual([])
})

test("looks up Beliefs and captures in bulk, and leaves out what does not exist", async () => {
  expect(ids(await catalog.named(["LAST", "RULE", "NONE"])).toSorted()).toEqual(["LAST", "RULE"])
  expect((await catalog.sourcesOf(["S-2", "S-9"])).map(({ id }) => id)).toEqual(["S-2"])
  expect(await Promise.all([catalog.named([]), catalog.sourcesOf([])])).toEqual([[], []])
})

test("samples Active Beliefs only, and at most as many as asked", async () => {
  expect((await catalog.sampleActive(50)).map(({ id }) => id).toSorted()).toEqual(["CODE", "GUESS", "LAST", "NEW"])
  expect(await catalog.sampleActive(2)).toHaveLength(2)
})

test("follows many Beliefs down at once, and counts what a limit leaves out", async () => {
  const resting = async (refs: string[], query: Omit<RestingQuery, "limit"> & { limit?: number } = {}) => {
    const { beliefs, total } = await catalog.restingOn(refs, { limit: 50, ...query })
    return [ids(beliefs), total]
  }
  expect(await resting(["CODE", "RULE"])).toEqual([["GUESS"], 1])
  expect(await resting(["GUESS"])).toEqual([[], 0])
  expect(await resting([])).toEqual([[], 0])
  const [first, ...others] = ["R-1", "R-2", "R-3"].map(id => belief({ id, kind: BeliefKind.Inferred, basis: basis([], ["NEW"]) }))
  await record(first!, ...others)
  await record(retired(first))
  expect(await resting(["NEW", "CODE"])).toEqual([["GUESS", "R-1", "R-2", "R-3"], 4])
  expect(await resting(["NEW", "CODE"], { limit: 2 })).toEqual([["GUESS", "R-1"], 4])
  expect(await resting(["NEW", "CODE"], { limit: 1, except: ["GUESS", "R-1"] })).toEqual([["R-2"], 2])
  // The commit that created a Belief, also if another one retired it.
  const creating = await catalog.commitsCreating(["GUESS", "R-1", "R-3", "NONE"])
  expect(creating.map(({ commit: { operation_id } }) => operation_id).toSorted()).toEqual(["op-2", "op-5"])
  expect(await catalog.commitsCreating([])).toEqual([])
})
