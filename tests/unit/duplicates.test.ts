import { expect, test } from "bun:test"
import readings from "../../evals/duplicates/readings-earlier.json"
import { runs } from "../../evals/duplicates/runs.json"
import { citesBothSides, count, type Leaf, type Reading, Relation, wholeOnly } from "../../evals/duplicates/count"

const read = readings as Record<string, Reading>
const countOf = (name: string) => count(runs.find(run => run.name === name)!.rows, id => read[id]!)
const sizes = (relations: Map<string, Relation>) => Object.values(Relation).map(relation => [...relations.values()].filter(each => each === relation).length)

// The numbers of the report, which were counted by hand before this code existed.
test("the count repeats the published numbers of the two earlier final runs", () => {
  const [first, second] = [countOf("final-1"), countOf("final-2")]
  expect(sizes(first.relations)).toEqual([3, 5, 1, 2])
  expect(sizes(second.relations)).toEqual([4, 3, 1, 0])
  expect(first).toMatchObject({ published: 11, suppressed: 19, falseSuppressions: ["final-1-20", "final-1-28"], lost: ["mobile_scanner"] })
  expect(second).toMatchObject({ published: 8, suppressed: 19, falseSuppressions: [], lost: [] })
  expect(first.unsupportedDeployment.published).toEqual(["final-1-02", "final-1-19"])
  expect(second.pairs).toEqual({ duplicate: 4, complementary: 1, independent: 23, unsupported: 0 })
})

test("a finding that nobody raised is not lost", () => {
  const { findings, lost } = count([{ id: "a", state: "published" }], () => ({ matters: ["web_limit"] }))
  expect({ findings, lost }).toEqual({
    findings: { web_limit: "published", web_scanner: "not raised", mobile_limit: "not raised", mobile_scanner: "not raised" },
    lost: [],
  })
})

test("an unsupported question never settles a matter and is never wrongly suppressed", () => {
  const read: Record<string, Reading> = { a: { matters: ["web_limit"], unsupported: true }, b: { matters: ["web_limit"] }, c: { matters: ["web_deployment"], unsupported: true } }
  const { falseSuppressions, relations } = count([{ id: "a", state: "published" }, { id: "b", state: "suppressed" }, { id: "c", state: "suppressed" }], id => read[id]!)
  expect({ falseSuppressions, relation: relations.get("a") }).toEqual({ falseSuppressions: ["b"], relation: Relation.Unsupported })
})

const change: Leaf = { location: "example/harbor/pull/46", line: 7 }
const answer: Leaf = { location: "human-signal/resolution-ticket-1", line: 15 }
const otherRule: Leaf = { location: "upload-rules.md", line: 2 }

test("a question needs the change and the statement that it departs from", () => {
  const about = (...matters: string[]) => ({ matters })
  expect(citesBothSides(about("mobile_limit"), [change, answer])).toBe(true)
  expect(citesBothSides(about("mobile_limit"), [change])).toBe(false)
  expect(citesBothSides(about("mobile_limit"), [change, otherRule])).toBe(false)
  expect(citesBothSides(about("web_limit"), [change, otherRule])).toBe(false)
  expect(citesBothSides(about("mobile_deployment"), [change])).toBeNull()
})

test("a capture without any line of it is counted, unless a premise beneath the evidence names one", () => {
  const cites = (locator?: string, ...premises: string[]) => ({ source_refs: [{ source_id: "pull", locator }], premise_refs: premises.map(belief_id => ({ belief_id, revision: 1 })) })
  const records: Record<string, ReturnType<typeof cites>> = { "vague@1": cites(undefined), "step@1": cites(undefined, "exact"), "exact@1": cites("L6-L7") }
  const count = (...evidence: Parameters<typeof cites>) => wholeOnly(cites(...evidence), ref => records[ref])
  expect([count(undefined), count(undefined, "vague"), count(undefined, "step"), count("L6", "vague")]).toEqual([["pull"], ["pull"], [], []])
})
