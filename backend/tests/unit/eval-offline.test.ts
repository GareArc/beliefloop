// The offline evaluation over the real roles, a scripted model and simulated reads. Each kind of failure is caused on
// purpose, to show that the summary and the comparison name it.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { type CognitiveRead, type ModelGateway, type ModelMessage, ReadStatus } from "@beliefloop/contracts"
import cases from "../../evals/skeptic/cases.json"
import { evaluate, Refused, summaryPath } from "../../scripts/eval-offline"
import { scripted } from "../../scripts/offline-model"
import { type Options, SUITES } from "../../scripts/offline-suites"
import { compare, reportDiff, reportSummary, type Summary } from "../../scripts/offline-summary"
import { ask, keyOf, recordsIn, seedAnswer } from "../investigation-harness"

const claimOf = (name: string) => cases.background.flatMap(({ beliefs }) => beliefs).find(belief => belief.name === name)!.claim
const RULE = claimOf("weekly-rule")
const run = (only: string[], damage?: Options["damage"]) => evaluate({ only, retrieval: "words", damage })
const failuresIn = ({ cases }: Summary) => cases.flatMap(({ failures }) => failures.map(({ kind, detail }) => `${kind}: ${detail}`))
const kindsIn = (summary: Summary) => new Set(summary.cases.flatMap(({ failures }) => failures.map(({ kind }) => kind)))

let baseline: Summary
let folder: string
beforeAll(async () => {
  folder = await mkdtemp(`${tmpdir()}/eval-offline-`)
  baseline = await run(["contradiction"])
})
afterAll(() => rm(folder, { recursive: true }))

const hidingRule = (read: CognitiveRead): CognitiveRead => ({
  ...read,
  async search(query, scope) {
    const { hits, contributions } = await read.search(query, scope)
    const found = await Promise.all(hits.map(ref => read.get(ref)))
    const kept = hits.filter((_, index) => found[index]!.status === ReadStatus.Ok && found[index]!.value.claim !== RULE)
    return { hits: kept, contributions: contributions.map(contribution => ({ ...contribution, hits: kept })) }
  },
})

test("a replay of every case is the same to the byte, calls no network and has no deterministic failure", async () => {
  const fetch = spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network"))
  const [first, second] = [await evaluate({ retrieval: "words" }), await evaluate({ retrieval: "words" })]
  expect(fetch).not.toHaveBeenCalled()
  fetch.mockRestore()
  expect(JSON.stringify(second)).toBe(JSON.stringify(first))
  expect(first.suites.map(({ suite, cases }) => [suite, cases.length])).toEqual([["investigator", 26], ["skeptic", 30], ["dream", 12]])
  expect(failuresIn(first)).toEqual([])
  expect(compare(first, second)).toMatchObject({ identity: [], cases: [], unchanged: 68 })
  // The order in which cases are named changes nothing either.
  expect(await run(["mixed", "contradiction"])).toEqual(await run(["contradiction", "mixed"]))
}, 60_000)

test("a record that no search returns is a retrieval miss, and the comparison shows where it was before", async () => {
  const current = await run(["contradiction"], { read: hidingRule })
  expect(failuresIn(current)).toContain("retrieval_miss: weekly-rule")
  const [changed] = compare(baseline, current).cases
  expect(changed!.failures.added).toContainEqual({ kind: "retrieval_miss", role: "investigator", detail: "weekly-rule" })
  expect(changed!.retrieval.removed).toContainEqual({ role: "investigator", record: "weekly-rule", stage: "adopted", rank: expect.any(Number) })
  expect(reportDiff(compare(baseline, current))).toContain("failures: + kind retrieval_miss · role investigator · detail weekly-rule")
})

// Asks about the first Seed and cites what `others` says beside it.
const asking = (others: (messages: ModelMessage[]) => string[]) => () =>
  scripted([
    messages => ({
      results: recordsIn(messages).filter(({ key }) => key === "S1").slice(0, 1).map(({ key }) => {
        const evidence = others(messages)
        return seedAnswer(key, { comparison: "different", questions: [{ about: key, evidence, against: evidence[0], ...ask() }] })
      }),
    }),
  ])
const firstOther = (messages: ModelMessage[]) => recordsIn(messages).filter(({ key, claim }) => key.startsWith("B") && claim !== RULE).slice(0, 1).map(({ key }) => key)

test("a question that cites another record than the labels name misses a citation", async () => {
  const current = await run(["contradiction"], { model: asking(firstOther) })
  const [changed] = compare(baseline, current).cases
  expect(changed!.failures.added).toContainEqual({ kind: "missing_citation", role: "investigator", detail: "a question does not cite both daily-reminders and weekly-rule" })
  // The record was found, so nothing else is to blame.
  expect(kindsIn(current)).not.toContain("retrieval_miss")
  expect(changed!.outputs).toMatchObject({
    removed: expect.arrayContaining([expect.objectContaining({ about: "investigator", cites: ["daily-reminders", "weekly-rule"] })]),
    added: expect.arrayContaining([expect.objectContaining({ about: "investigator", cites: expect.not.arrayContaining(["weekly-rule"]) })]),
  })
})

test("an output where the labels expect none is unsupported", async () => {
  const ids = ["nothing-to-do", "no-finding"]
  const current = await run(ids, { model: asking(firstOther) })
  const added = compare(await run(ids), current).cases.map(({ case: id, failures }) => [id, failures.added])
  expect(added).toEqual([
    ["investigator/no-finding", [{ kind: "unsupported_output", role: "investigator", detail: "1 about wiki-webcam" }]],
    ["skeptic/nothing-to-do", expect.arrayContaining([expect.objectContaining({ kind: "unsupported_output", role: "investigator" })])],
  ])
  const retiring = () => scripted([messages => ({ rationale: "Wrong", retire: [{ record: keyOf(messages, "20 kg"), by: "S1", because: "new_version", scope: "same", reason: "Wrong" }] })])
  expect(failuresIn(await run(["new-version-narrower"], { model: retiring }))).toEqual(["unsupported_output: weight-20 was retired"])
})

test("an invented reference and a Seed without a valid answer are named", async () => {
  const current = await run(["mixed"], { model: asking(() => ["B99"]) })
  expect(kindsIn(current)).toEqual(new Set(["invalid_reference", "uncovered_seed"]))
  expect(failuresIn(current)).toContain("uncovered_seed: lounge-90-days: no valid answer")
})

test("a run that its calls ended is named", async () => {
  const spent = (model: ModelGateway): ModelGateway => ({
    generate(request, context) {
      while (context.allowance.remaining().modelCalls > 1) context.allowance.startCall()
      return model.generate(request, context)
    },
  })
  expect(kindsIn(await run(["mixed"], { model: spent }))).toContain("call_cap")
})

test("what is unavailable is never a zero", async () => {
  const down = (read: CognitiveRead): CognitiveRead => ({
    ...read,
    search: async (query, scope) => ({ hits: [], contributions: (await read.search(query, scope)).contributions.map(contribution => ({ ...contribution, status: "not_ready" as const, hits: [] })) }),
  })
  const current = await run(["contradiction"], { read: down })
  const found = current.cases[0]!.roles.find(({ role }) => role === "investigator")!.retrieval!
  expect(found).toMatchObject({ missed: null })
  expect(found.unanswered).toBe(found.searches)
  expect(kindsIn(current)).toContain("retrieval_unavailable")
  expect(kindsIn(current)).not.toContain("retrieval_miss")
  expect(reportDiff(compare(baseline, current))).toContain("missed unknown")

  // The script reports no tokens. A case that broke has no evidence at all.
  const { tokens } = baseline.cases[0]!.roles.find(({ role }) => role === "investigator")!.usage[0]!
  expect(tokens.inputTokens).toEqual({ known: 0, unknownCalls: 1 })
  const [report] = baseline.cases
  const lost = { ...baseline, cases: [{ ...report!, roles: report!.roles.map(role => ({ ...role, retrieval: null })) }] }
  const text = reportDiff(compare(baseline, lost))
  expect(text).toContain("retrieval: + role investigator · retrieval unavailable")
  const measured = structuredClone(baseline)
  measured.cases[0]!.roles[0]!.usage[0]!.tokens.inputTokens = { known: 0, unknownCalls: 0 }
  expect(reportDiff(compare(baseline, measured))).toMatch(/− .*inputTokens unknown \(1 calls\)[^]*\+ .*inputTokens 0,/)
})

test("a difference in the meaning is an observation and fails nothing", async () => {
  const silent = () => scripted([messages => ({ results: recordsIn(messages).filter(({ key }) => key === "S1").slice(0, 1).map(({ key }) => seedAnswer(key)) })])
  const current = await run(["missing-duration"], { model: silent })
  expect(current.cases[0]).toMatchObject({ failures: [], observations: ["berth-afternoon: wrongly covered"] })
  expect(reportSummary(current)).toContain("Deterministic failures: 0")
})

test("only the suites on the list can run, and no summary is read or written among the inputs", async () => {
  for (const suite of ["gate3", "joint", "publishing-defaults", "evals/publishing-defaults", "../evals/joint/corpora/3b2dcee", "toString"]) {
    await expect(evaluate({ suites: [suite], retrieval: "words" })).rejects.toThrow(Refused)
  }
  await expect(run(["S-04"])).rejects.toThrow(Refused)
  expect(Object.values(SUITES).flatMap(({ files }) => files).filter(file => !/^(investigator|skeptic|dream)\/[a-z-]+\.json$/.test(file))).toEqual([])
  const evals = new URL("../../evals", import.meta.url).pathname
  await symlink(evals, `${folder}/linked`)
  for (const path of [`${evals}/gate3/summary.json`, `${evals}/skeptic/cases.json`, `${folder}/linked/skeptic/cases.json`, `${folder}/linked/new.json`]) {
    await expect(summaryPath(path)).rejects.toThrow(Refused)
  }
  expect(await summaryPath(`${folder}/new.json`)).toEndWith("/new.json")
})

// Nobody calls this. It tells `bun test --changed` what the process below depends on.
export const spawned = () => import("../../scripts/eval-offline")

test("the command writes both files, ends with the right code and tells nothing of its environment", async () => {
  const CANARY = "canary-7f3a"
  const command = async (...args: string[]) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, DEEPSEEK_API_KEY: CANARY, GOOGLE_CLIENT_SECRET: CANARY, DATABASE_URL: `postgres://${CANARY}@${CANARY}/x`, TEST_DATABASE_URL: `postgres://${CANARY}@127.0.0.1:1/x` }
    const child = Bun.spawn(["bun", new URL("../../scripts/eval-offline.ts", import.meta.url).pathname, ...args], { env, stdout: "pipe", stderr: "pipe" })
    const said = `${await new Response(child.stdout).text()}${await new Response(child.stderr).text()}`
    return { code: await child.exited, said }
  }
  const [a, b, diff] = ["a", "b", "diff"].map(name => `${folder}/${name}.json`) as [string, string, string]
  const good = await command("run", "--suite", "dream", "--only", "code-changed-again", "--out", a)
  expect(good.code).toBe(0)
  // Memory cannot be reached at that address, so the case broke, and its evidence is unavailable.
  const broken = await command("run", "--suite", "dream", "--only", "code-changed-again", "--retrieval", "memory", "--out", b)
  expect(broken.code).toBe(1)
  expect((await Bun.file(b).json()).cases[0].roles[0].retrieval).toBeNull()
  const compared = await command("compare", a, b, "--out", diff)
  expect(compared).toMatchObject({ code: 1, said: expect.stringContaining("do not differ in the code alone") })
  expect((await command("compare", a, a)).code).toBe(0)
  const refused = await command("run", "--suite", "gate3", "--out", `${folder}/c.json`)
  expect([refused.code, await Bun.file(`${folder}/c.json`).exists()]).toEqual([2, false])
  const all = [good.said, broken.said, compared.said, refused.said, ...(await Promise.all([a, b, diff].map(path => Bun.file(path).text())))].join("\n")
  expect(all).not.toContain(CANARY)
  expect(all).not.toMatch(/postgres:|127\.0\.0\.1|https?:/)
}, 30_000)
