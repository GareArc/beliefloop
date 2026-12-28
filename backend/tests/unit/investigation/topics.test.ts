// SIMULATED model and catalog. These tests check what a role is shown of the topic catalog and which suggestions are
// recorded, not whether a suggestion is a good one.
import { beforeEach, expect, test } from "bun:test"
import { type BeliefRef, Judgment, OutputType, type TopicProposal } from "@beliefloop/contracts"
import { OUTCOME, type TopicCatalog } from "../../../src/modules/investigation"
import { normalizeName, type TopicEntry } from "../../../src/modules/topics"
import { admitLines, answering, answers, ask, calling, inference, investigationHarness, keyOf, plan, seedAnswer } from "../../investigation-harness"

const RULE = "Export files are deleted after 30 days"
const entry = (id: string, name: string, overrides: Partial<TopicEntry> = {}): TopicEntry => ({ id, name, description: `All about ${name}`, isActive: false, findings: 0, ...overrides })
const EXPORTS = entry("topic-exports", "Data exports", { isActive: true, findings: 4, description: `Files that leave the product. ${"More of it. ".repeat(15)}` })
const LOGIN = entry("topic-login", "Login")

const catalogOf = (...entries: TopicEntry[]): TopicCatalog & { asked: string[] } => {
  const asked: string[] = []
  return {
    asked,
    async suggest(text, limit) {
      asked.push(text)
      return entries.filter(({ name }) => name.split(" ").some(word => text.toLowerCase().includes(word.toLowerCase().slice(0, 5)))).slice(0, limit)
    },
    describe: async ids => entries.filter(({ id }) => ids.includes(id)),
  }
}

let harness: ReturnType<typeof investigationHarness>
let job: BeliefRef
beforeEach(async () => {
  harness = investigationHarness()
  await admitLines(harness.core, "handbook", [{ claim: RULE, kind: "asserted" }])
  ;[job] = (await admitLines(harness.core, "export-job", [{ claim: "Nightly job keeps export files for 60 days" }])) as [BeliefRef]
})

// A question about an inference, and one about the rule, each with these topics as the model wrote them.
const asking = (first: unknown, second: unknown = []) =>
  answering(messages => {
    const key = keyOf(messages, RULE)
    return [
      seedAnswer("S1", {
        comparison: "different",
        evidence: ["S1", key],
        inferences: [inference(["S1", key], { ask: ask({ topics: first }) })],
        questions: [{ about: key, evidence: ["S1", key], ...ask({ topics: second }) }],
      }),
    ]
  })
const topicsIn = ({ results }: { results: { outputs: { type: string; topics?: TopicProposal[] }[] }[] }) =>
  results[0]!.outputs.filter(({ type }) => type === OutputType.Review).map(({ topics }) => topics)
const promptOf = (request: { messages: { content: unknown }[] }) => request.messages[0]!.content as string

test("one search from the Seeds shows the entries, and a question reuses one by key without another call", async () => {
  const topics = catalogOf(EXPORTS, LOGIN)
  const run = await harness.investigate([job], [plan(), asking(["T1"], [{ name: "Retention", description: "How long data is kept" }])], { topics })
  expect(topicsIn(run)).toEqual([[{ tagId: EXPORTS.id }], [{ name: "Retention", description: "How long data is kept" }]])
  expect(run.requests).toHaveLength(2)
  expect(topics.asked).toHaveLength(1)
  const shown = promptOf(run.requests[1]!)
  expect(shown).toContain('{"key":"T1","name":"Data exports"')
  expect(shown).toContain("[cut]")
  expect(shown).not.toContain(EXPORTS.id)
  expect(shown).not.toContain("Login")
  expect(run.requests[1]!.instructions).toContain("Topics\n")
  expect(run.calls.filter(({ operation }) => operation.startsWith("topics."))).toMatchObject([{ operation: "topics.search", output: [{ id: EXPORTS.id }] }])
  expect(Judgment.safeParse({ results: run.results }).success).toBe(true)
})

test("the tools find an entry and read it in full, and a round for them alone is no progress", async () => {
  const run = await harness.investigate([job], [
    plan(),
    calling(["search_topics", { seeds: ["S1"], input: { text: "login page" } }]),
    calling(["get_topics", { seeds: ["S1"], input: { keys: ["T1", "T2", "T9"] } }]),
    asking(["T2", "T1", "T2"]),
  ], { topics: catalogOf(EXPORTS, LOGIN) })
  expect(topicsIn(run)[0]).toEqual([{ tagId: LOGIN.id }, { tagId: EXPORTS.id }])
  const steps = run.calls.filter(({ operation, input }) => operation === "investigation.retrieve" && input.origin === "agent")
  expect(steps.map(({ output }) => [output.status, output.gained])).toEqual([["ok", false], ["ok", false]])
  const last = run.requests.at(-1)!
  // The two rounds gained nothing, so the last call offers no tools and shows both entries.
  expect(last.tools).toEqual([])
  expect(promptOf(last)).toContain('"key":"T2"')
  expect(run.calls.find(({ operation }) => operation === "topics.get")!.output).toMatchObject([{ id: EXPORTS.id, findings: 4 }, { id: LOGIN.id }])
})

test("a name that was shown is the entry itself, and what cannot be used costs no repair", async () => {
  const long = { name: "x".repeat(61), description: "Too long" }
  const many = ["a", "b", "c", "d"].map(name => ({ name, description: name }))
  const run = await harness.investigate([job], [plan(), asking([{ name: " data  EXPORTS", description: "Mine" }, "T7", "topic-login", long], many)], { topics: catalogOf(EXPORTS) })
  expect(topicsIn(run)).toEqual([[{ tagId: EXPORTS.id }], many.slice(0, 3)])
  expect(run.requests.map(({ purpose }) => purpose)).toEqual(["planning", "judgment"])
  expect(run.calls.find(({ operation }) => operation === OUTCOME)!.output.seeds[0].ignoredTopics).toEqual(["T7", "topic-login", long, many[3]])
})

test.each([[undefined], [null], ["Exports"], [[{ name: "No description" }]], [[]]])("topics %p record none", async topics => {
  const run = await harness.investigate([job], [plan(), asking(topics)], { topics: catalogOf(EXPORTS) })
  expect(topicsIn(run)).toEqual([undefined, undefined])
  expect(run.requests).toHaveLength(2)
})

test("without a catalog nothing is offered, shown or recorded", async () => {
  const run = await harness.investigate([job], [plan(), asking(["T1", { name: "Retention", description: "Kept" }])])
  expect(topicsIn(run)).toEqual([undefined, undefined])
  for (const { instructions, messages, tools } of run.requests) expect(JSON.stringify([instructions, messages, tools])).not.toMatch(/topic/i)
})

test("a catalog that fails costs the question its Topics only, and a stop still stops", async () => {
  const failing: TopicCatalog = { suggest: () => Promise.reject(new Error("down")), describe: () => Promise.reject(new Error("down")) }
  const run = await harness.investigate([job], [plan(), calling(["search_topics", { seeds: ["S1"], input: { text: "exports" } }]), asking(["T1"])], { topics: failing })
  expect(run.results[0]!.outputs).toHaveLength(3)
  expect(topicsIn(run)).toEqual([undefined, undefined])
  const stop = new AbortController()
  const stopping: TopicCatalog = { ...failing, suggest: () => (stop.abort(), Promise.reject(new Error("down"))) }
  await expect(harness.investigate([job], [plan(), answers()], { topics: stopping, signal: stop.signal })).rejects.toThrow()
})

test("the Skeptic suggests Topics in discovery too", async () => {
  const run = await harness.seekConflicts([job], [
    plan(),
    answering(messages => [
      seedAnswer("S1", { comparison: "different", evidence: ["S1", keyOf(messages, RULE)], questions: [{ about: keyOf(messages, RULE), evidence: ["S1"], ...ask({ topics: ["T1"] }) }] }),
    ]),
  ], { topics: catalogOf(EXPORTS) })
  expect(topicsIn(run)).toEqual([[{ tagId: EXPORTS.id }]])
})

test.each([
  ["Upload limits", " upload\t LIMITS "],
  ["Straße", "STRASSE"],
  ["ΟΔΟΣ", "οδοσ"],
  ["ｗｅｂ", "Web"],
  ["Caf\u00e9", "Cafe\u0301"],
])("%p and %p are one name", (one, two) => expect(normalizeName(one)).toBe(normalizeName(two)))
test("names that only resemble each other stay apart", () => {
  expect(normalizeName("Upload limit")).not.toBe(normalizeName("Upload limits"))
  expect(normalizeName("Up load")).not.toBe(normalizeName("Upload"))
})
