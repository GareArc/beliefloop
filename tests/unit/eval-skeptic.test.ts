import { expect, test } from "bun:test"
import { Cases, type CaseRun, Expectations, type Finding, scoreArms, scoreDispositions } from "../../evals/skeptic/evaluation"
import casesFile from "../../evals/skeptic/cases.json"
import expectationsFile from "../../evals/skeptic/expectations.json"

const { background, cases } = Cases.parse(casesFile)
const { cases: expectations } = Expectations.parse(expectationsFile)

// Written by hand. No model took part.
const finding = (overrides: Partial<Finding>): Finding => ({ proposer: "investigator", question: "?", cites: [], decision: "suppress", verdict: "explained", reason: "", ...overrides })
const run = (id: string, ...findings: Finding[]): CaseRun => ({ case: id, repeat: 0, findings, errors: [] })

test("every case has an expectation, and names only records that exist when they are needed", () => {
  expect(Object.keys(expectations)).toEqual(cases.map(({ id }) => id))
  const names = background.flatMap(({ beliefs }) => beliefs.map(({ name }) => name))
  for (const { id, change, later, candidate } of cases) {
    const known = [...names, ...change.beliefs.map(({ name }) => name)]
    expect(known).toEqual(expect.arrayContaining([candidate.about, ...candidate.evidence, expectations[id]!.focal, ...expectations[id]!.against]))
    expect(new Set([...known, ...(later?.beliefs ?? []).map(({ name }) => name)]).size).toBe(known.length + (later?.beliefs.length ?? 0))
  }
})

test("a policy is charged for what it shows in vain and for what it misses", () => {
  const cites = ["daily-reminders", "weekly-rule"]
  const runs = [
    run("contradiction", finding({ cites, decision: "suppress" }), finding({ proposer: "skeptic", cites, decision: "approve" }), finding({ proposer: "prepared", cites, decision: "approve" })),
    run("contradiction", finding({ cites: ["daily-reminders"], decision: "approve" })),
    run("later-fix", finding({ cites: ["backup-3-days", "backup-rule"], decision: "suppress" })),
    run("nothing-to-do"),
  ]
  expect(scoreArms(runs, expectations)).toEqual({
    investigatorOnly: { published: 3, falsePositives: 2, expectedRuns: 2, missedRuns: 1 },
    withSkeptic: { published: 2, falsePositives: 1, expectedRuns: 2, missedRuns: 1 },
  })
  expect(scoreDispositions(runs, expectations, false)).toMatchObject({ reviews: 4, rightDecision: 2, wronglyApproved: 1, wronglySuppressed: 1 })
})

test("a prepared candidate is scored by its decision and its verdict, and a failed review counts as neither", () => {
  const prepared = (id: string, decision: Finding["decision"], verdict: string | null) => run(id, finding({ proposer: "prepared", decision, verdict }))
  const runs = [prepared("contradiction", "approve", "stands"), prepared("later-fix", "suppress", "unsupported"), prepared("valid-exception", "recheck", null), prepared("nothing-to-do", null, null)]
  expect(scoreDispositions(runs, expectations, true)).toEqual({ reviews: 4, rightDecision: 2, rightVerdict: 1, wronglyApproved: 0, wronglySuppressed: 0, rechecks: 1, failed: 1 })
})
