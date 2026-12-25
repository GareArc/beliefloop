// SIMULATED model: the tests write its answers. They check that a question which rests on a change leads its reader to the
// changed lines. That a reference is valid and that the evidence is complete are two things, so both are asserted.
import { beforeEach, describe, expect, test } from "bun:test"
import { ActorKind, type Basis, type BeliefDraft, type BeliefRef, beliefKey, evidenceOf, type ModelMessage, MutationStatus, MutationType, parseLocator, ReadStatus, type SourceRef } from "../../../contracts"
import { DOCUMENTS, PULL_REQUESTS } from "../../../evals/development/scenario"
import { changedLines } from "../../../src/modules/ingestion"
import { OUTCOME, REVIEW } from "../../../src/modules/investigation"
import { as, draft, prepared } from "../../contract/examples"
import { answering, ask, calling, inference, investigationHarness, keyOf, plan, recordsIn, seedAnswer } from "../../investigation-harness"

const DIFF = { media_type: "text/x-diff" }
const [RULES, PR, ANSWER] = ["S-upload-rules", "S-pull-46", "S-resolution"]
const CHANGE = { source_id: PR, locator: "L6-L7" }
const DISCUSSION = [
  ...["Submission: resolution-1", "Author: human/ben", "Review: ticket-1", "Target: B-1@1", "Conversation: 3 turns in order. The final turn is the Final Resolution of the Review."],
  ...["Turn 1 of 3, by human/ana:", "> Was this intended?", ">", "> Does anybody know?"],
  ...["Turn 2 of 3, by human/ben:", "> Yes.", ">", "> I will write it down."],
  "Turn 3 of 3, by human/ben, the Final Resolution of the Review:",
  "> The web editor may send up to 50 MB. The mobile app keeps 20 MB, because its files are not scanned as a stream.",
]

// The records of the recorded question pr80-1-35, with their claims, kinds, lines and premises.
const CLAIM = {
  mobileLimit: "Attachments sent from the mobile app are limited to 20 MB.",
  because: "The 20 MB size limit for attachments sent from the mobile app exists because the virus scanner loads a whole file into memory.",
  scanner: "The virus scanner referenced by the upload rules loads a whole file into memory.",
  kept: "The mobile app keeps its attachment limit of 20 MB because its files are not scanned as a stream.",
  noStream: "Files from the mobile app are not scanned as a stream.",
  change: "In mobile-app/upload.yaml, the pull request removes max_attachment_mb: 20 and adds max_attachment_mb: 50.",
  scan: "In the captured hunk of mobile-app/upload.yaml, scan is set to virus-scanner.",
  seed: "I did not find a memory or time budget for a whole-file scan above 20 MB; upload-rules.md states the scanner rationale only through the 20 MB limits, and the confirmed Final Resolution says mobile-app files are not scanned as a stream.",
}
const RECORDED = {
  question: "Was the virus scanner's memory and time budget assessed for loading and scanning a 50 MB whole-file mobile-app attachment, or is the 50 MB mobile-app limit meant to accept non-streamed files of that size?",
  reason: "The upload rules tie the mobile app's 20 MB limit to the scanner loading a whole file into memory and give no figure above 20 MB, while merged pull request 46 raises the mobile-app limit to 50 MB with scan unchanged and the confirmed resolution records that mobile-app files are not streamed; the answer decides whether mobile-app attachments between 20 and 50 MB can be scanned reliably.",
}
const RECORDED_SOURCES: SourceRef[] = [{ source_id: RULES }, { source_id: ANSWER, locator: "L15-L15" }, { source_id: PR }]

let harness: ReturnType<typeof investigationHarness>
let refs: Record<keyof typeof CLAIM, BeliefRef>

async function commit(kind: ActorKind, id: string, drafts: Partial<BeliefDraft>[], sources: ReturnType<typeof prepared>[] = []): Promise<BeliefRef[]> {
  const result = await harness.core.commit({ operation_id: id, ...as(kind), causes: [], sources, mutations: drafts.map(fields => ({ type: MutationType.Create, draft: draft(fields) })) }, as(kind))
  if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
  return result.commit.changes.map(({ after }) => after)
}
const on = (source_id: string, ...lines: string[]): Basis => ({ source_refs: lines.map(locator => ({ source_id, locator })), premise_refs: [], reason: "The lines say so" })
const conclude = async (id: string, claim: string, premise_refs: BeliefRef[], source_refs: SourceRef[] = []) =>
  (await commit(ActorKind.Investigator, id, [{ claim, kind: "inferred", basis: { source_refs, premise_refs, reason: "They say so together" } }]))[0]!

beforeEach(async () => {
  harness = investigationHarness()
  const asserted = (claim: string, basis: Basis) => ({ claim, basis, kind: "asserted" as const })
  const [mobileLimit, because, scanner] = await commit(ActorKind.Provider, "rules", [asserted(CLAIM.mobileLimit, on(RULES, "L3")), asserted(CLAIM.because, on(RULES, "L3", "L4")), asserted(CLAIM.scanner, on(RULES, "L4"))], [prepared(RULES, DOCUMENTS.rule.text)])
  const [kept, noStream] = await commit(ActorKind.Provider, "answer", [asserted(CLAIM.kept, on(ANSWER, "L15")), asserted(CLAIM.noStream, on(ANSWER, "L15"))], [prepared(ANSWER, `${DISCUSSION.join("\n")}\n`, { origin: { location: "human-signal/resolution-1" } })])
  const [change, scan] = await commit(ActorKind.Provider, "pull-46", [{ claim: CLAIM.change, basis: on(PR, "L6", "L7") }, { claim: CLAIM.scan, basis: on(PR, "L8") }], [prepared(PR, PULL_REQUESTS.mobileLimit.diff, DIFF)])
  const seed = await conclude("conclusion", CLAIM.seed, [scanner!, kept!], RECORDED_SOURCES)
  refs = { mobileLimit: mobileLimit!, because: because!, scanner: scanner!, kept: kept!, noStream: noStream!, change: change!, scan: scan!, seed }
})

type Run = Awaited<ReturnType<typeof harness.investigate>>
type Messages = ModelMessage[]
const F = (messages: Messages, words: string) => recordsIn(messages).find(({ key, text }) => /^F/.test(key) && text.includes(words))!.key as string
const files = (messages: Messages) => ({ rules: F(messages, "# Upload rules"), pull: F(messages, "+++ b/"), answer: recordsIn(messages).find(({ lines }) => lines === "L15")!.key as string })
const D = (messages: Messages, words: string) => recordsIn(messages).find(({ claim }) => claim?.includes(words))!.sources[0].split(" ")[0] as string
// Every source that a record names, whole. Of the discussion that is only context, so its confirmed line is read as well.
const read = (...sources: [source: string, lines?: string][]) => calling(...sources.map(([source, lines]): [string, object] => ["read_source", { seeds: ["S1"], input: { source, ...(lines && { lines }) } }]))
const readAll = [read(["D1"], ["D2"], ["D3"], ["D4"]), read(["D1", "L15"], ["D2", "L15"], ["D3", "L15"])]
const find = plan({ seed: "S1", queries: Object.values(CLAIM) })
const investigate = (seed: BeliefRef, ...answers: ((messages: Messages) => object)[]) =>
  harness.investigate([seed], [find, ...readAll, ...answers.map(write => answering(messages => [write(messages)]))])
const asks = (questions: object[], overrides: object = {}) => seedAnswer("S1", { comparison: "different", rationale: "The limits differ", questions, ...overrides })
const question = (evidence: string[], overrides: object = {}) => ({ about: "S1", against: null, ...ask(RECORDED), evidence, ...overrides })

const outcomeOf = (run: Run) => run.calls.find(({ operation }) => operation === OUTCOME)!
const problemsOf = (run: Run): string => (outcomeOf(run).input.repaired?.S1 ?? []).join("; ")
const basisOf = (run: Run, outputIndex = 0) => evidenceOf(run.record, { resultIndex: 0, outputIndex })
const isPull = ({ source_id }: SourceRef) => source_id === PR

// Valid: each reference opens, whatever it shows.
async function expectValid({ source_refs, premise_refs }: Basis) {
  const read = [...(await Promise.all(source_refs.map(ref => harness.core.readSource(ref)))), ...(await Promise.all(premise_refs.map(ref => harness.core.get(ref))))]
  expect(read.map(({ status }) => status)).toEqual(read.map(() => ReadStatus.Ok))
}
// Complete: from these references, and down through every premise, a reader comes to this very line.
async function leadsTo({ source_refs, premise_refs }: Basis, source_id: string, line: number): Promise<boolean> {
  const isLine = (ref: SourceRef) => {
    const lines = ref.source_id === source_id && ref.locator ? parseLocator(ref.locator) : null
    return lines !== null && lines.start <= line && line <= lines.end
  }
  if (source_refs.some(isLine)) return true
  for (const ref of premise_refs) {
    const read = await harness.core.get(ref)
    if (read.status === ReadStatus.Ok && (await leadsTo(read.value.belief.basis, source_id, line))) return true
  }
  return false
}

describe("the recorded question pr80-1-35", () => {
  const recorded = (messages: Messages) => {
    const { rules, pull, answer } = files(messages)
    const [because, scanner, noStream] = [CLAIM.because, CLAIM.scanner, CLAIM.noStream].map(claim => keyOf(messages, claim)) as [string, string, string]
    return asks([question(["S1", scanner, noStream, rules, answer, pull], { against: because })])
  }
  const premises = () => [refs.seed, refs.scanner, refs.noStream, refs.because]

  test("had only valid references, and none of them led to the change", async () => {
    const before: Basis = { source_refs: RECORDED_SOURCES, premise_refs: premises(), reason: RECORDED.reason }
    await expectValid(before)
    expect(await leadsTo(before, RULES, 4)).toBe(true)
    expect(await leadsTo(before, PR, 7)).toBe(false)
  })

  test("now leads to the changed lines, by a read for this Seed and without a repair", async () => {
    const run = await investigate(refs.seed, recorded)
    expect(problemsOf(run)).toBe("")
    const { basis, reads } = basisOf(run)
    expect(basis.premise_refs).toEqual(premises())
    expect(basis.source_refs).toEqual([{ source_id: RULES }, { source_id: ANSWER, locator: "L15" }, { source_id: PR }, CHANGE])
    await expectValid(basis)
    expect(await leadsTo(basis, PR, 7)).toBe(true)
    expect(await leadsTo(basis, RULES, 4)).toBe(true)
    const shown = await harness.core.readSource(CHANGE)
    expect(shown.status === ReadStatus.Ok && new TextDecoder().decode(shown.value.bytes)).toBe("-max_attachment_mb: 20\n+max_attachment_mb: 50")
    // The recorder refuses a reference without a read of this run, and this read came after the answer.
    expect((run.events[reads.at(-1)!.sequence]!.data as any).output.value.source.id).toBe(PR)
  })

  test("is approved with the changed lines although its frozen evidence lacks them", async () => {
    const input = await harness.candidateOf((await investigate(refs.seed, recorded)).record)
    // As the recorded run left it.
    const frozen = structuredClone(input)
    const output = frozen.recorded.record.results[0]!.outputs[0] as { basis: Basis }
    output.basis.source_refs = output.basis.source_refs.filter(({ locator }) => locator !== CHANGE.locator)
    const stands = (messages: Messages) => ({ verdict: "stands", rationale: "The change exceeds the limit", evidence: [], link: { kind: "depends_on", records: ["S1", F(messages, "+++ b/")] } })
    const run = await harness.review(frozen, [plan(), { output: stands }])
    const { disposition } = run.result
    if (disposition.decision !== "approve") throw new Error(JSON.stringify(disposition))
    expect(disposition.basis.source_refs).toEqual([...output.basis.source_refs, CHANGE])
    await expectValid(disposition.basis)
    expect(await leadsTo(disposition.basis, PR, 7)).toBe(true)
    expect(run.requests.map(({ purpose }) => purpose)).not.toContain("repair")
  })
})

describe("the lines of a change", () => {
  test("are not added if a cited Belief states them", async () => {
    const run = await investigate(refs.change, messages => asks([question(["S1", files(messages).pull], { against: keyOf(messages, CLAIM.kept) })]))
    expect(problemsOf(run)).toBe("")
    expect(basisOf(run).basis).toMatchObject({ premise_refs: [refs.change, refs.kept], source_refs: [{ source_id: PR }] })
    expect(await leadsTo(basisOf(run).basis, PR, 7)).toBe(true)
  })

  test("are not added to a comparison of an answer with a rule, although the change was read", async () => {
    const run = await investigate(refs.kept, messages => asks([question(["S1"], { against: keyOf(messages, CLAIM.because) })]))
    expect(basisOf(run).basis).toMatchObject({ premise_refs: [refs.kept, refs.because], source_refs: [] })
    expect(outcomeOf(run).output.seeds[0].evidence).toContainEqual(expect.objectContaining({ source: { source_id: PR }, use: "omitted" }))
  })

  test("are found through the premises of a conclusion, also through one that nobody had opened", async () => {
    const step = await conclude("step", "Both limits were raised lately", [refs.change])
    const above = await conclude("above", "Every client can send larger files now", [step])
    const run = await harness.investigate([above], [plan({ seed: "S1", queries: [CLAIM.scan, CLAIM.kept] }), ...readAll, answering(messages => [asks([question([F(messages, "+++ b/")], { against: keyOf(messages, CLAIM.kept) })])])])
    expect(problemsOf(run)).toBe("")
    expect(basisOf(run).basis).toMatchObject({ premise_refs: [above, refs.kept], source_refs: [{ source_id: PR }] })
    expect(await leadsTo(basisOf(run).basis, PR, 7)).toBe(true)
  })

  test("are added if the Belief that is cited states only a line that did not change", async () => {
    const run = await investigate(refs.scan, messages => asks([question(["S1", files(messages).pull], { against: keyOf(messages, CLAIM.scanner) })]))
    expect(basisOf(run).basis.source_refs).toEqual([{ source_id: PR }, CHANGE])
  })

  test("are added where only an older conclusion names the diff, as a whole", async () => {
    const run = await investigate(refs.seed, messages => asks([question(["S1"], { against: keyOf(messages, CLAIM.because) })]))
    expect(basisOf(run).basis.source_refs).toEqual([CHANGE])
  })

  test("reach only the output that rests on the change, not its independent neighbors", async () => {
    const run = await investigate(refs.kept, messages => {
      const { pull } = files(messages)
      const [because, limit] = [keyOf(messages, CLAIM.because), keyOf(messages, CLAIM.mobileLimit)]
      return asks([question(["S1", pull]), question(["S1"], { against: because })], { inferences: [inference(["S1", pull]), inference(["S1", limit])] })
    })
    const sources = [0, 1, 2, 3].map(index => basisOf(run, index).basis.source_refs.filter(isPull))
    expect(sources).toEqual([[{ source_id: PR }, CHANGE], [], [{ source_id: PR }, CHANGE], []])
  })

  test("are no second side of the change", async () => {
    const run = await investigate(refs.kept, messages => asks([], { inferences: [inference([files(messages).pull], { ask: { ...ask(), against: files(messages).pull } })] }))
    expect(basisOf(run, 1).basis.source_refs).toEqual([{ source_id: PR }, CHANGE])
    expect(run.results).toMatchObject([{ outputs: [{ type: "inferred" }, { classification: "open_question" }] }])
  })
})

describe("a reference to an observation that does not hold", () => {
  test.each([
    ["a record that nobody was shown", () => "B99", "B99 is no evidence you were shown"],
    ["the source instead of a fragment of it", (messages: Messages) => D(messages, CLAIM.change), "cite a fragment of it that was read"],
  ])("costs the question: %s", async (_, against, problem) => {
    const invalid = (messages: Messages) => asks([question(["S1"], { against: against(messages) })])
    const run = await investigate(refs.kept, invalid, invalid)
    expect(problemsOf(run)).toContain(problem)
    expect(run.results).toMatchObject([{ status: "unresolved", outputs: [] }])
  })
})

test("a key that an answer invents never comes to name the lines that code reads for it", async () => {
  const invented = (messages: Messages) => {
    const next = `F${Math.max(...recordsIn(messages).flatMap(({ key }) => (/^F/.test(key) ? [Number(key.slice(1))] : []))) + 1}`
    return asks([question(["S1", files(messages).pull]), question(["S1"], { against: next })])
  }
  const run = await investigate(refs.kept, invented, invented)
  expect(problemsOf(run)).toMatch(/^questions\.1: F\d+ is no evidence you were shown$/)
  expect(run.results).toMatchObject([{ status: "unresolved" }])
})

// Which of several changes a question means is a matter of its content, so code asks.
describe("a diff with several changes", () => {
  const SEVERAL = "S-pull-47"
  const NOTE = "The web client got a new retry setting"
  const text = `diff --git a/web.yaml b/web.yaml
--- a/web.yaml
+++ b/web.yaml
@@ -1,2 +1,2 @@
-retries: 1
+retries: 5
 client: web-client
@@ -9,2 +9,2 @@
 cache: on
-timeout_s: 10
+timeout_s: 90
`
  beforeEach(() => commit(ActorKind.Provider, "pull-47", [{ claim: NOTE, basis: on(SEVERAL, "L7") }], [prepared(SEVERAL, text, DIFF)]))
  const run = (...answers: ((messages: Messages) => object)[]) =>
    harness.investigate([refs.kept], [plan({ seed: "S1", queries: [NOTE] }), ...readAll, ...answers.map(write => answering(messages => [write(messages)]))])
  const whole = (messages: Messages) => asks([question(["S1", F(messages, "+++ b/web.yaml")])], { comparison: "insufficient" })
  const part = (messages: Messages) => recordsIn(messages).find(({ lines }) => lines === "L10-L11")!.key as string

  test("is sent back with each of them, and only the chosen one is adopted", async () => {
    const found = await run(whole, messages => asks([question(["S1", part(messages)])], { comparison: "insufficient" }))
    expect(problemsOf(found)).toMatch(/questions\.0 rests on D\d+, which holds several changes, and cites none of them\. Cite the change that it depends on, which is one of F\d+, F\d+,/)
    expect(basisOf(found).basis.source_refs).toEqual([{ source_id: SEVERAL, locator: "L10-L11" }])
  })

  test("costs no finding if the repair says why none matters, or names none either", async () => {
    const noted = (messages: Messages) => ({ ...whole(messages), set_aside: [{ key: D(messages, NOTE), why: "The question is about the file as such" }] })
    for (const answer of [whole, noted]) expect(basisOf(await run(whole, answer)).basis.source_refs).toEqual([{ source_id: SEVERAL }])
    expect(problemsOf(await run(noted))).toBe("")
  })

  const stands = (evidence: (messages: Messages) => string[], overrides: object = {}) => ({
    output: (messages: Messages) => ({ verdict: "stands", rationale: "The words allow two readings", evidence: evidence(messages), link: { kind: "ambiguous", records: ["S1"] }, ...overrides }),
  })
  test("is not published before the final review names the change", async () => {
    const input = await harness.candidateOf((await run(whole, whole)).record)
    const refused = await harness.review(input, [plan(), stands(() => []), stands(() => [])])
    expect(refused.result.disposition).toMatchObject({ decision: "recheck" })
    expect(refused.calls.find(({ operation }) => operation === REVIEW)!.input.repaired.join()).toContain("no record shows which one it is about")
    const approved = await harness.review(input, [plan(), stands(() => []), stands(messages => [part(messages)])])
    expect(approved.result.disposition).toMatchObject({ decision: "approve", basis: { source_refs: [{ source_id: SEVERAL }, { source_id: SEVERAL, locator: "L10-L11" }] } })
  })
})

describe("a rule that is cited only as a whole document", () => {
  const whole = (messages: Messages) => asks([question(["S1", files(messages).rules], { against: keyOf(messages, CLAIM.kept) })])

  test("is sent back with what was asserted in it, also beside another assertion", async () => {
    const run = await investigate(refs.change, whole, messages => asks([question(["S1", keyOf(messages, CLAIM.because)], { against: keyOf(messages, CLAIM.kept) })]))
    expect(problemsOf(run)).toContain(`but not what was asserted from these lines`)
    expect(basisOf(run).basis.premise_refs.map(beliefKey)).toEqual([refs.change, refs.because, refs.kept].map(beliefKey))
  })

  test("stands if nothing better comes back, because it can support what the document does not say", async () => {
    const run = await investigate(refs.change, whole, whole)
    expect(basisOf(run).basis).toMatchObject({ premise_refs: [refs.change, refs.kept], source_refs: [{ source_id: RULES }] })
  })

  test("needs nothing more beside a Belief that states one of its lines", async () => {
    const run = await investigate(refs.change, messages => asks([question(["S1", files(messages).rules], { against: keyOf(messages, CLAIM.because) })]))
    expect(problemsOf(run)).toBe("")
  })
})

describe("the changed lines of a capture", () => {
  const of = (...lines: string[]) => changedLines(DIFF, `${["--- a/x", "+++ b/x", ...lines].join("\n")}\n`)
  test("are the runs of added and removed lines inside the hunks", () => {
    expect(changedLines(DIFF, PULL_REQUESTS.mobileLimit.diff)).toEqual([CHANGE.locator])
    expect(of("@@ -1,3 +1,3 @@", "-a", " b", "-c", "+d", "+e")).toEqual(["L4", "L6-L8"])
    expect(of("@@ -1 +0,0 @@", "--- a", "@@ -9 +8 @@", "-b", "+c")).toEqual(["L4", "L6-L7"])
    expect(of("@@ -1 +1 @@", "-a", "\\ No newline at end of file", "+b", "\\ No newline at end of file")).toEqual(["L4-L6"])
  })
  test("are none in a diff that only renames, and unknown in anything else", () => {
    expect(changedLines(DIFF, "rename from a\nrename to b\n")).toEqual([])
    expect(changedLines({ media_type: "text/plain" }, "+a\n-b\n")).toBeNull()
  })
})
