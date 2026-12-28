import { describe, expect, test } from "bun:test"
import { DISCOVERY_OPERATIONS, EntityKind, KindCoverage, SearchCoverage } from "@beliefloop/contracts/http"
import { EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"

type Result = typeof EXAMPLES.discover.response
const named = NAMED_EXAMPLES.discover!.responses! as unknown as Record<string, { value: Result }>
const RESULTS: [string, Result][] = [["the example", EXAMPLES.discover.response], ...Object.entries(named).map(([name, { value }]) => [name, value] as [string, Result])]

describe("the search over everything", () => {
  test.each(RESULTS)("%s: tells the coverage of every kind, and what was not searched has no count", (_, { items, total, counts, coverage }) => {
    expect(coverage.map(({ kind }) => kind).sort()).toEqual(Object.values(EntityKind).sort())
    for (const { kind, state } of coverage) {
      const hits = items.filter(({ entity }) => entity.ref.kind === kind)
      expect(counts[kind] === null, kind).toBe(state === "not_searched")
      expect(hits.length, kind).toBe(counts[kind] ?? 0)
    }
    expect(Object.values(counts).reduce<number>((sum, count) => sum + (count ?? 0), 0)).toBe(total)
  })

  test("without the index for meaning it still answers in the same shape and says that hits can be missing", () => {
    const { coverage, items } = named.degraded!.value
    expect(coverage.find(({ kind }) => kind === "belief")).toEqual({ kind: "belief", state: "degraded", methods: ["words"], reason: "meaning_unavailable" })
    expect(items.some(({ matched }) => matched === "meaning")).toBe(false)
    expect(items.length).toBeGreaterThan(0)
  })

  test("a coverage that says nothing about a kind, or contradicts itself, is refused", () => {
    const { coverage } = EXAMPLES.discover.response
    const [first, second] = [coverage[0]!, coverage[1]!]
    for (const broken of [coverage.slice(1), [...coverage.slice(1), second]]) expect(SearchCoverage.safeParse(broken).success).toBe(false)
    expect(KindCoverage.safeParse({ ...first, state: "degraded" }).success).toBe(false)
    expect(KindCoverage.safeParse({ ...first, reason: "unavailable" }).success).toBe(false)
    expect(KindCoverage.safeParse({ ...first, state: "not_searched", reason: "unavailable" }).success).toBe(false)
  })

  test("the filters combine, and an unknown kind or one that comes twice is refused", () => {
    const { query } = DISCOVERY_OPERATIONS.discover
    expect(query.parse({})).toEqual({ sort: "relevance", limit: 50, offset: 0 })
    expect(query.safeParse({ q: "upload", kinds: "ticket,belief", status: "open", state: "active", topic: "t", participant: "robin", sort: "newest", limit: "5", offset: "5" }).success).toBe(true)
    for (const refused of [{ kinds: "ticket,review" }, { kinds: "ticket,ticket" }, { kinds: "" }, { q: "" }, { q: "x".repeat(201) }, { sort: "best" }]) expect(query.safeParse(refused).success, JSON.stringify(refused)).toBe(false)
  })

  test("related records are asked for by the key of a reference", () => {
    const { params } = DISCOVERY_OPERATIONS.listRelated
    for (const key of ["ticket:ticket-1", "belief:belief-rule", "document:upload-rules.md"]) expect(params.safeParse({ key }).success).toBe(true)
    for (const key of ["ticket-1", "review:1", "ticket:"]) expect(params.safeParse({ key }).success, key).toBe(false)
  })
})
