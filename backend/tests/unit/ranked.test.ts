import { describe, expect, test } from "bun:test"
import { excerptOf } from "../../src/application/discovery/finders"
import { compareRanked, hasWordStart, rankInMemory, RankOrder } from "../../src/shared/ranked"

const row = (key: string, tier: number, at: string | null, title = "") => ({ id: key, key, tier, at, title })

describe("the order of a mixed list", () => {
  const [early, late] = ["2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"]
  const rows = [row("ticket:2", 1, early, "b"), row("ticket:1", 1, early, "b"), row("topic:1", 1, null, "a"), row("belief:1", 2, late, "Z"), row("member:1", 0, null, "b")]
  const sorted = (order: RankOrder) => rows.toSorted(compareRanked(order)).map(({ key }) => key)

  test("goes by rank, then by time, then by key, and what has no time comes last", () => {
    expect(sorted(RankOrder.Relevance)).toEqual(["member:1", "ticket:1", "ticket:2", "topic:1", "belief:1"])
    expect(sorted(RankOrder.Newest)).toEqual(["belief:1", "ticket:1", "ticket:2", "member:1", "topic:1"])
    expect(sorted(RankOrder.Oldest)).toEqual(["ticket:1", "ticket:2", "belief:1", "member:1", "topic:1"])
    expect(sorted(RankOrder.Title)).toEqual(["belief:1", "topic:1", "member:1", "ticket:1", "ticket:2"])
  })

  test("does not depend on the order in which the records came", () => {
    for (const order of Object.values(RankOrder)) expect(rows.toReversed().toSorted(compareRanked(order)).map(({ key }) => key)).toEqual(sorted(order))
  })
})

test("a word begins after anything that is no letter or digit, and anywhere in a script without spaces", () => {
  for (const [title, start, expected] of [["upload", "up", true], ["re-upload", "up", true], ["reupload", "up", false], ["reupload upload", "up", true], ["élan", "lan", false], ["上传限制", "限", true], ["v2上传", "2", false]] as const) {
    expect([title, start, hasWordStart(title, start)]).toEqual([title, start, expected])
  }
})

test("an exact ID wins over words, and every word has to occur somewhere", () => {
  const records = [
    { id: "a", at: null, title: "Upload b", texts: [] },
    { id: "b", at: null, title: "Nothing", texts: [] },
    { id: "c", at: null, title: "Other", texts: ["upload", "B"] },
    { id: "d", at: null, title: "Upload", texts: [] },
  ]
  const { rows, total } = rankInMemory(records, { text: " UPLOAD  b ", exact: "b", order: RankOrder.Relevance, limit: 2 }, id => id)
  expect([rows.map(({ id, tier }) => [id, tier]), total]).toEqual([[["b", 0], ["a", 1]], 3])
})

test("an excerpt is the line with the most words, as it stands there, and it cuts no character in two", () => {
  expect(excerptOf(["one upload", "  Upload LIMIT", "limit"], ["limit", "upload"])).toBe("  Upload LIMIT")
  expect(excerptOf(["nothing"], ["upload"])).toBeNull()
  expect(excerptOf([], ["upload"])).toBeNull()
  const cut = excerptOf([`${"😀".repeat(400)}upload${"😀".repeat(400)}`], ["upload"])!
  expect([cut.isWellFormed(), [...cut].length, cut.includes("upload")]).toEqual([true, 300, true])
})
