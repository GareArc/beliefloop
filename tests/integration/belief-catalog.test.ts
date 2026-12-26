import { afterAll, beforeAll, expect, test } from "bun:test"
import { type Belief, BeliefKind, BeliefState } from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import type { BeliefCatalog, RestingQuery } from "../../src/modules/cognitive-core"
import { belief, commit, prepared } from "../contract/examples"
import { createMigratedDatabase } from "./support"

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
let catalog: BeliefCatalog
let record: (...revisions: Belief[]) => Promise<void>

const ids = (beliefs: Belief[]) => beliefs.map(({ id, revision }) => `${id}@${revision}`)
const basis = (sources: string[], premises: string[] = []) => ({
  source_refs: sources.map(source => {
    const [source_id, locator] = source.split(" ")
    return { source_id: source_id!, ...(locator && { locator }) }
  }),
  premise_refs: premises.map(belief_id => ({ belief_id, revision: 1 })),
  reason: "It says so",
})
const all = { limit: 50, offset: 0 }

beforeAll(async () => {
  migrated = await createMigratedDatabase()
  const stores = createCanonicalStores(migrated.database)
  catalog = stores.catalog
  record = (...revisions) =>
    stores.unitOfWork.write(async ({ nextWatermark, sources, log }) => {
      if (nextWatermark === 1) await sources.add([prepared("S-1", "one\ntwo\n"), prepared("S-2", "three\n")])
      const changes = revisions.map(({ id, revision }) => ({
        before: revision === 1 ? null : { belief_id: id, revision: revision - 1 },
        after: { belief_id: id, revision },
      }))
      await log.append({
        commit: { ...commit, operation_id: `op-${nextWatermark}`, watermark: nextWatermark, changes },
        revisions,
        requestFingerprint: "request",
      })
    })
  const code = belief({ id: "CODE", claim: "Ünusual default: 50% of_pages\\public", basis: basis(["S-1 L1", "S-2"]) })
  const rule = belief({ id: "RULE", kind: BeliefKind.Asserted, claim: "Pages are private", scope: "All editions", basis: basis(["S-1 L2"]) })
  const guess = belief({ id: "GUESS", kind: BeliefKind.Inferred, claim: "They conflict", basis: basis([], ["CODE", "RULE"]) })
  await record(code, rule)
  await record(guess)
  await record(belief({ ...rule, id: "NEW", claim: "Pages are private by default" }), {
    ...rule,
    revision: 2,
    state: BeliefState.Retired,
    retirement_reason: "A later statement",
    replaced_by: { belief_id: "NEW", revision: 1 },
  })
  // Two wordings, as only a store from before version 0.6 can hold them. Only the first one cites S-2.
  await record(belief({ id: "OLD", claim: "First wording", basis: basis(["S-2"]) }))
  await record(belief({ id: "OLD", revision: 2, claim: "Second wording", basis: basis(["S-1"]) }))
})
afterAll(() => migrated.drop())

test("lists heads, the last recorded first, and counts them whatever state and kind are asked for", async () => {
  const counts = { active: { observed: 2, asserted: 1, inferred: 1 }, retired: { observed: 0, asserted: 1, inferred: 0 } }
  const whole = await catalog.list(all)
  expect({ ...whole, beliefs: ids(whole.beliefs) }).toEqual({ beliefs: ["OLD@2", "RULE@2", "NEW@1", "GUESS@1", "CODE@1"], total: 5, counts })
  const archive = await catalog.list({ ...all, state: BeliefState.Retired })
  expect({ ...archive, beliefs: ids(archive.beliefs) }).toEqual({ beliefs: ["RULE@2"], total: 1, counts })
  const observed = await catalog.list({ state: BeliefState.Active, kind: BeliefKind.Observed, limit: 1, offset: 1 })
  expect({ ...observed, beliefs: ids(observed.beliefs) }).toEqual({ beliefs: ["CODE@1"], total: 2, counts })
})

test("searches every word in the claim, subject, aspect and scope, without case and without wildcards", async () => {
  const found = async (text: string) => ids((await catalog.list({ ...all, text })).beliefs)
  expect(await found("PRIVATE editions")).toEqual(["RULE@2", "NEW@1"])
  expect(await found("ünusual 50% of_pages\\public")).toEqual(["CODE@1"])
  expect(await found("5_%")).toEqual([])
  expect(await found("First")).toEqual([])
  expect((await catalog.list({ ...all, text: "private" })).counts).toMatchObject({ active: { asserted: 1 }, retired: { asserted: 1 } })
})

test("follows direct citations of any wording, and never through an inference", async () => {
  expect(ids((await catalog.list({ ...all, sourceId: "S-2" })).beliefs)).toEqual(["OLD@2", "CODE@1"])
  // Any of several captures, each Belief once, with counts of the same ones.
  expect(ids((await catalog.list({ ...all, sourceIds: ["S-2", "S-unknown"] })).beliefs)).toEqual(["OLD@2", "CODE@1"])
  const both = await catalog.list({ ...all, limit: 2, offset: 1, sourceIds: ["S-2", "S-1"] })
  expect({ ...both, beliefs: ids(both.beliefs) }).toMatchObject({ beliefs: ["RULE@2", "NEW@1"], total: 4, counts: { active: { observed: 2, asserted: 1, inferred: 0 }, retired: { asserted: 1 } } })
  expect(await catalog.list({ ...all, sourceIds: [] })).toMatchObject({ beliefs: [], total: 0 })
  expect((await catalog.citationsOf("S-2")).map(({ ref, belief }) => [ref, ...ids([belief])])).toEqual([
    [{ source_id: "S-2" }, "OLD@2"],
    [{ source_id: "S-2" }, "CODE@1"],
  ])
  // OLD cited it first in its other wording, and RULE still does after its retirement.
  expect((await catalog.citationsOf("S-1")).map(({ belief: { id }, revisions }) => [id, revisions])).toEqual([["OLD", [2]], ["RULE", [1, 2]], ["NEW", [1]], ["CODE", [1]]])
  expect((await catalog.citationsOf("S-1")).map(({ ref: { locator }, belief: { id } }) => [id, locator])).toEqual([
    ["OLD", undefined],
    ["RULE", "L2"],
    ["NEW", "L2"],
    ["CODE", "L1"],
  ])
  expect(ids(await catalog.citing("RULE"))).toEqual(["GUESS@1"])
  expect(ids(await catalog.citing("GUESS"))).toEqual([])
  expect(ids(await catalog.replacedBy("NEW"))).toEqual(["RULE@2"])
  expect(ids(await catalog.replacedBy("RULE"))).toEqual([])
})

test("looks up revisions, heads and captures in bulk, and leaves out what does not exist", async () => {
  expect(ids(await catalog.revisionsOf("OLD"))).toEqual(["OLD@1", "OLD@2"])
  expect(await catalog.revisionsOf("NONE")).toEqual([])
  expect(ids(await catalog.headsOf(["OLD", "RULE", "NONE"])).toSorted()).toEqual(["OLD@2", "RULE@2"])
  expect(ids(await catalog.exactly([{ belief_id: "OLD", revision: 1 }, { belief_id: "RULE", revision: 7 }]))).toEqual(["OLD@1"])
  expect((await catalog.sourcesOf(["S-2", "S-9"])).map(({ id }) => id)).toEqual(["S-2"])
  expect(await Promise.all([catalog.headsOf([]), catalog.exactly([]), catalog.sourcesOf([])])).toEqual([[], [], []])
})

test("samples Active heads only, and at most as many as asked", async () => {
  expect((await catalog.sampleActive(50)).map(({ id }) => id).toSorted()).toEqual(["CODE", "GUESS", "NEW", "OLD"])
  expect(await catalog.sampleActive(2)).toHaveLength(2)
})

test("follows many exact revisions down at once, and counts what a limit leaves out", async () => {
  const at = (...keys: string[]) => keys.map(key => ({ belief_id: key.split("@")[0]!, revision: Number(key.split("@")[1]) }))
  const resting = async (refs: string[], query: Omit<RestingQuery, "limit"> & { limit?: number } = {}) => {
    const { revisions, total } = await catalog.restingOn(at(...refs), { limit: 50, ...query })
    return [ids(revisions), total.beliefs, total.revisions]
  }
  expect(await resting(["CODE@1", "RULE@1"])).toEqual([["GUESS@1"], 1, 1])
  // A citation of the first revision is none of the second one.
  expect(await resting(["RULE@2"])).toEqual([[], 0, 0])
  expect(await resting([])).toEqual([[], 0, 0])
  await record(...["R-1", "R-2", "R-3"].map(id => belief({ id, kind: BeliefKind.Inferred, basis: basis([], ["NEW"]) })))
  await record(belief({ id: "R-1", revision: 2, kind: BeliefKind.Inferred, state: BeliefState.Retired, retirement_reason: "Wrong", basis: basis([], ["NEW"]) }))
  expect(await resting(["NEW@1", "CODE@1"])).toEqual([["GUESS@1", "R-1@1", "R-1@2", "R-2@1", "R-3@1"], 4, 5])
  expect(await resting(["NEW@1", "CODE@1"], { limit: 2 })).toEqual([["GUESS@1", "R-1@1", "R-1@2"], 4, 5])
  expect(await resting(["NEW@1", "CODE@1"], { limit: 1, except: at("GUESS@1", "R-1@1") })).toEqual([["R-2@1"], 3, 3])
  expect(await resting(["NEW@1", "CODE@1"], { exceptBeliefs: ["R-1", "GUESS"] })).toEqual([["R-2@1", "R-3@1"], 2, 2])
  const writing = await catalog.commitsWriting(at("GUESS@1", "R-2@1", "R-3@1", "NEW@7"))
  expect(writing.map(({ commit: { operation_id } }) => operation_id).toSorted()).toEqual(["op-2", "op-6"])
  expect(await catalog.commitsWriting([])).toEqual([])
})
