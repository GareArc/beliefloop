import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { $ } from "bun"
import { loadExpectations } from "../../evals/expectations"
import { loadInputs } from "../../evals/scenario"
import { EVIDENCE, type Group, hashOfFolder, problemsOf, requireUnchanged, scenarioOf } from "../../scripts/eval-gate3-group"
import { reportOf } from "../../scripts/eval-gate3-report"
import type { Plan, StateRecord } from "../../scripts/eval-gate3-run"
import { scoreRepetition } from "../../scripts/eval-gate3-score"

const DEVELOPMENT = new URL("../../evals/gate3/development/", import.meta.url).pathname
let folder: string
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "gate3-group-"))
  await cp(DEVELOPMENT, folder, { recursive: true })
})
afterAll(() => rm(folder, { recursive: true, force: true }))

describe("an external group", () => {
  test("is read by the unchanged loaders", async () => {
    const scenario = scenarioOf({ group: "external", folder })
    expect((await loadInputs(scenario)).captures).toHaveLength(4)
    expect((await loadExpectations(scenario)).cases).toHaveLength(3)
  })

  test("has the hash that the documented command gives, over every file", async () => {
    const shown = await $`sh -c "find . -type f | LC_ALL=C sort | xargs sha256sum | sha256sum"`.cwd(folder).text()
    expect(await hashOfFolder(folder)).toBe(shown.split(" ")[0]!)
  })

  test("is refused without a hash, and after any change or extra file", async () => {
    const group: Group = { group: "external", folder, hash: await hashOfFolder(folder) }
    await requireUnchanged(group)
    await expect(requireUnchanged({ ...group, hash: undefined })).rejects.toThrow("needs --hash")
    await writeFile(join(folder, "NOTES.md"), "later")
    await expect(requireUnchanged(group)).rejects.toThrow("not what was locked")
    await rm(join(folder, "NOTES.md"))
  })

  test("has to be outside the repository", () => {
    expect(() => scenarioOf({ group: "external", folder: DEVELOPMENT })).toThrow("outside the repository")
    expect(() => scenarioOf({ group: "external", folder: "relative" })).toThrow("absolute path")
  })
})

describe("the rules of the format", () => {
  const load = async () => ({ inputs: await loadInputs("gate3/development"), expectations: await loadExpectations("gate3/development") })

  test("hold for the development group", async () => {
    const { inputs, expectations } = await load()
    expect(problemsOf(inputs, expectations)).toEqual([])
  })

  test("name what the runner could not use", async () => {
    const { inputs, expectations } = await load()
    const [first] = expectations.cases
    const cases = [
      { ...first!, id: "Upper" },
      { ...first!, id: "gone", known: [], incoming: "D-99", reply: "nobody", must_cite: [] },
      { ...first!, id: "uncited", must_cite: ["D-04"] },
    ]
    expect(problemsOf(inputs, { ...expectations, cases })).toEqual([
      "the case Upper needs an ID of at most 25 lowercase letters, digits and hyphens",
      "case-gone has no known capture",
      "case-gone names D-99, which is no capture",
      "case-gone names nobody, which is no reply",
      "case-uncited has to cite D-04 and never admits it",
    ])
  })

  test("keep the words of the evaluator out of what a model reads", async () => {
    const { inputs, expectations } = await load()
    const text = inputs.replies["web-only"]!
    const replies = { ...inputs.replies, limit: `${text} And more.`, wrapped: "one\ntwo" }
    expect(problemsOf({ ...inputs, replies }, expectations)).toEqual([
      "the name limit stands in a text that a model reads",
      "the reply web-only stands in the reply limit",
      "the reply wrapped is not one line of text",
    ])
  })
})

describe("the report", () => {
  const plan = {
    group: "regression", evidence: EVIDENCE.regression, isLocked: true, sha: "abc", isClean: true, inputs: {}, modelsHash: "", quietMs: 1, changedSettings: {},
    branches: [{ name: "control", known: [], incoming: "", reply: null }, ...["a", "b"].map(name => ({ name, known: [], incoming: "", reply: name }))],
  } as Plan
  const record = { name: "a", feedback: { entry: "statement", admission: null }, origin: null, identity: null, databases: { core: "", memory: "" }, steps: [], problems: [], restarts: [], candidates: [], ms: 0 } as unknown as StateRecord
  async function report(broken: string | null) {
    const score = scoreRepetition([], await loadExpectations("gate3/development"), {}, null)
    return reportOf(plan, [{ repetition: "r1", startedAt: "", score, broken, invalid: {}, records: [record], forwarded: { ms: 1, stopped: broken, underWay: 3, calls: [] } }])
  }

  test("says what a run on known inputs is", async () => {
    const { markdown, summary } = await report(null)
    expect(markdown).toContain("REGRESSION ONLY")
    expect(summary.evidence).toContain("no acceptance evidence")
  })

  test("names a statement as no feedback path, in every state", async () => {
    const { markdown, summary } = await report(null)
    expect(summary.repetitions[0]!.feedbackPaths).toEqual({ control: "none", a: "statement", b: "missing" })
    expect(markdown).toContain("1 times the feedback came as a statement")
  })

  test("lists what was not judged apart from the failures", async () => {
    const { markdown } = await report(null)
    const [, failed, open] = /## Failed checks\n([^]*?)## Checks that were not judged\n([^]*?)## How the feedback/.exec(markdown)!
    expect(open).toContain("old judgments resolve to identical bytes without a model")
    expect(failed).not.toContain("old judgments")
  })

  test("marks a stopped repetition, with the calls whose usage nobody knows", async () => {
    const { markdown } = await report("SIGINT at noon")
    expect(markdown).toContain("BROKEN: SIGINT at noon")
    expect(markdown).toContain("3 more calls had no answer")
  })
})
