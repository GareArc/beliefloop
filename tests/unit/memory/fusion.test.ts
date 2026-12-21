import { expect, test } from "bun:test"
import { contiguous, fuseRanks, inOrder, RRF_K } from "../../../src/modules/memory"
import { commit } from "../../contract/examples"

const ref = (id: string, revision = 1) => ({ belief_id: id, revision })

test("fusion merges duplicate exact references, keeps every list's rank and orders by reciprocal rank", () => {
  const fused = fuseRanks([
    inOrder([ref("A"), ref("B"), ref("C")]),
    inOrder([ref("C"), ref("A")]),
    inOrder([ref("D"), ref("A", 2)]),
  ])
  expect(fused.map(({ ref }) => `${ref.belief_id}@${ref.revision}`)).toEqual(["A@1", "C@1", "D@1", "B@1", "A@2"])
  expect(fused[0]).toEqual({ ref: ref("A"), score: 1 / (RRF_K + 1) + 1 / (RRF_K + 2), ranks: [1, 2, null] })
  // Two revisions of one Belief are different exact references and stay apart.
  expect(fused.at(-1)!.ranks).toEqual([null, null, 2])
})

test("a list that repeats a reference keeps its first rank, and ties never depend on map order", () => {
  expect(fuseRanks([inOrder([ref("A"), ref("A"), ref("B")])])).toEqual([
    { ref: ref("A"), score: 1 / (RRF_K + 1), ranks: [1] },
    { ref: ref("B"), score: 1 / (RRF_K + 3), ranks: [3] },
  ])
  expect(fuseRanks([inOrder([ref("X")]), inOrder([ref("Y")])]).map(({ ref }) => ref.belief_id)).toEqual(["X", "Y"])
  // Explicit ranks may leave gaps, as the neighbor channel does below the candidate a neighbor was reached from.
  expect(fuseRanks([inOrder([ref("S")]), [{ ref: ref("N"), rank: 2 }]]).map(({ ref }) => ref.belief_id)).toEqual(["S", "N"])
  expect(fuseRanks([])).toEqual([])
})

test("replay takes only the contiguous entries after the checkpoint", () => {
  const at = (watermark: number) => ({ commit: { ...commit, watermark }, revisions: [] as never[] })
  const watermarks = (from: number, list: number[]) => contiguous(list.map(at), from).map(({ commit }) => commit.watermark)
  expect(watermarks(3, [2, 3, 4, 4, 5, 7, 8])).toEqual([4, 5])
  expect(watermarks(3, [5, 6])).toEqual([])
  expect(watermarks(0, [1, 2, 3])).toEqual([1, 2, 3])
})
