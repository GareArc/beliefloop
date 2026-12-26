// What became of a pull request, two versions of a document and a conclusion, over HTTP on the composed application and
// PostgreSQL. SIMULATED: GitHub, the answers of the model, which this file writes, and the judgments of a person.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, beliefKey } from "../../contracts"
import { type ApiOperations, NOT_SHOWN, type OperationResult, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS, RULE_UPDATE } from "../../evals/development/scenario"
import { type Application, compose } from "../../src/composition"
import { type Clock, systemClock } from "../../src/shared/clock"
import { draft } from "../contract/examples"
import { FakeGitHub, fromScenario } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { historian } from "./evidence-support"
import { conclude, discuss, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

// In every private text, and in the answer of the model that nobody accepted.
const PRIVATE = "kestrel"
const { repository } = PULL_REQUESTS.webLimit
const RULE = DOCUMENTS.rule
const stated = (claim: string, lines: string, quote: string) => ({ beliefs: [extracted({ claim, evidence: [{ lines, quote }] })] })
const seen = (claim: string) => ({ beliefs: [extracted({ kind: "observed", claim, evidence: [{ lines: "L1", quote: "diff --git" }] })] })

// The answer to a request, by words that only its material holds. The first match counts.
let isBroken = true
const ANSWERS: [string, () => unknown][] = [
  [CONCLUSIONS.scoped.text.slice(0, 20), () => ({ beliefs: TWO_DEFAULTS })],
  ["This replaces the earlier limit", () => stated("The web editor accepts 50 MB", "L2", "limited to 50 MB")],
  ["# Upload rules", () => stated("The web editor accepts 20 MB", "L2", "limited to 20 MB")],
  ["web-editor/upload.yaml", () => seen("The change raises the limit")],
  ["thumbnails/config.yaml", () => ({ beliefs: [] })],
  ["bulk-import/upload.yaml", () => (isBroken ? { [PRIVATE]: `${PRIVATE} is no answer` } : seen("The import accepts 500 MB"))],
]
let modelCalls = 0
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    modelCalls++
    const text = (await request.text()).replaceAll("\\n", "\n")
    const content = JSON.stringify(ANSWERS.find(([marker]) => text.includes(marker))![1]())
    return Response.json({ model: "served", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
  },
})

let ahead = 0
const clock: Clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("webFix"), fromScenario("uncovered")])
github.fail = call => {
  if (call === `read ${PULL_REQUESTS.webFix.number}`) throw new Error("No connection")
}
const open = (url: string) =>
  compose(
    { databaseUrl: url, memoryDatabaseUrl: memoryUrlOf(url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, clock, modelConfig: simulatedModels(vendor.url.href.replace(/\/$/, "/v1")), encoder: encoderA(), github },
  )

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let ticketId: string
let aboutChange: string
let inferred: BeliefRef
let calls = 0

async function answered(path: string, { from = app, member = "alex", method = "GET" }: { from?: Pick<Application, "api">; member?: string; method?: string } = {}) {
  const response = await from.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, ...(method !== "GET" && { body: "{}" }) })
  return { status: response.status, text: await response.text() }
}
async function get<K extends keyof ApiOperations>(_: K, path: string): Promise<OperationResult<ApiOperations[K]>> {
  const { status, text } = await answered(path)
  if (status !== 200) throw new Error(`${path}: ${status} ${text}`)
  return JSON.parse(text)
}
type Subject = Record<string, string | number>
const pathOf = (subject: Subject) => `/api/provenance?${new URLSearchParams(Object.entries(subject).map(([name, value]): [string, string] => [name, String(value)]))}`
const provenanceOf = (subject: Subject) => get("getProvenance", pathOf(subject))
const pull = (name: keyof typeof PULL_REQUESTS) => ({ repository, number: PULL_REQUESTS[name].number })
const version = (number: number) => ({ document: RULE.name, version: number })
const totalCalls = (usage: { calls: number }[]) => usage.reduce((total, { calls }) => total + calls, 0)
const inputTokens = (usage: { inputTokens: { known: number } }[]) => usage.reduce((total, { inputTokens }) => total + inputTokens.known, 0)

// Works until nothing is due, with every wait for a retry passed.
async function settle() {
  for (let round = 0; round < 6; round++) {
    await app.sources.drain()
    ahead += 10 * 60_000
  }
}

beforeAll(async () => {
  database = await createEmptyDatabase()
  app = await open(database.url)
  await app.sources.addRepository(repository)
  await app.sources.backfill(repository)
  await app.sources.addDocument({ name: RULE.name, content: RULE.text })
  await settle()
  await app.sources.addVersion({ name: RULE.name, content: RULE_UPDATE })
  await settle()

  // An inference on the change and on the first version, one question that names the change itself and one about the
  // inference alone.
  const history = historian(app)
  const change = (await provenanceOf(pull("webLimit"))).direct.beliefs[0]!.ref
  const rule = (await provenanceOf(version(1))).direct.beliefs[0]!.ref
  const cite = (...premise_refs: BeliefRef[]) => ({ source_refs: [], premise_refs, reason: "The records say so" })
  const commit = await history.judge("investigate-1", [change, rule], reads => ({
    results: [
      {
        seed: change,
        status: "covered",
        outputs: [
          { type: "inferred", draft: draft({ claim: "The change departs from the rule", kind: "inferred", confidence: "medium", basis: cite(change, rule) }), reads: reads(change, rule) },
          { type: "review", classification: "open_question", intent: { target: { ref: change }, question: "Who asked for the change?", reason: "Nobody is named", delivery: "board" }, basis: cite(change), reads: reads(change) },
          { type: "review", classification: "open_question", intent: { target: { ref: change }, question: `Is ${PRIVATE} involved?`, reason: PRIVATE, delivery: "board" }, basis: { ...cite(change), reason: PRIVATE }, reads: reads(change) },
        ],
      },
    ],
  }))
  inferred = commit!.changes[0]!.after
  await history.judge("investigate-2", [inferred], reads => ({
    results: [{ seed: inferred, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: { target: { ref: inferred }, question: "Is the higher limit intended?", reason: "They differ", delivery: "board" }, basis: cite(inferred), reads: reads(inferred) }] }],
  }))
  const approve = async (operationId: string, about: BeliefRef) => (await history.review(operationId, { resultIndex: 0, outputIndex: operationId === "investigate-1" ? 1 : 0 }, [about], "approve", "Both are current"))!.id
  aboutChange = await approve("investigate-1", change)
  ticketId = await approve("investigate-2", inferred)
  await discuss(app.interaction, ticketId)
  calls = modelCalls
})
afterAll(async () => {
  await app.close()
  await database.drop()
  await vendor.stop(true)
})

test("a pull request leads to its one attempt, its capture, what cites it and what follows from that", async () => {
  const answer = await provenanceOf(pull("webLimit"))
  const { operationId, capture, direct, downstream } = answer
  expect(answer).toMatchObject({ record: pull("webLimit"), processing: { state: "admitted", attempts: 1, failure: null, settledAt: expect.any(String) }, missing: [], notShown: NOT_SHOWN })
  expect(answer.attempts).toMatchObject([{ actor: { kind: "provider" }, status: "completed", failure: null, usage: [{ calls: 1 }] }])
  expect(capture!.ref).toEqual({ source_id: `source-${operationId}` })
  expect(direct.beliefs).toMatchObject([{ belief: { claim: "The change raises the limit", state: "active" }, citations: [{ source_id: capture!.ref.source_id, locator: "L1" }], isAdmitted: true }])
  // The Ticket about the inference alone names nothing that cites the capture.
  expect(direct.tickets.map(({ finding, via }) => [finding.id, via])).toEqual([[aboutChange, [direct.beliefs[0]!.ref]]])
  expect(downstream.beliefs.map(({ belief, distance }) => [belief.ref, distance])).toEqual([[inferred, 1]])
  expect(downstream.tickets.map(({ finding }) => finding.id)).toEqual([ticketId])
  expect(downstream).toMatchObject({ unlisted: 0, isComplete: true })
  // The same from the capture, and exact lines on from there.
  expect(await provenanceOf({ sourceId: capture!.ref.source_id })).toEqual(answer)
})

test("from a Belief to its exact evidence and back", async () => {
  const { ref, citations } = (await provenanceOf(version(1))).direct.beliefs[0]!
  const { sources } = await get("getBelief", `/api/beliefs/${beliefKey(ref)}`)
  expect(sources.map(({ ref }) => ref)).toEqual(citations)
  const { source_id, locator } = citations[0]!
  const { lines } = await get("getSourceFragment", `/api/sources/${source_id}/fragment?locator=${locator}`)
  expect(lines.filter(({ isCited }) => isCited).map(({ text }) => text)).toEqual([RULE.text.split("\n")[1]!])
  expect((await provenanceOf({ sourceId: source_id })).direct.beliefs.map(({ ref }) => ref)).toContainEqual(ref)
})

test("two versions of a document stay two records, and a shared descendant adds no usage to either", async () => {
  const [first, second] = [await provenanceOf(version(1)), await provenanceOf(version(2))]
  expect([first, second].map(({ record, direct }) => [record, direct.beliefs.map(({ belief }) => belief.claim)])).toEqual([[version(1), ["The web editor accepts 20 MB"]], [version(2), ["The web editor accepts 50 MB"]]])
  expect(first.capture!.ref).not.toEqual(second.capture!.ref)
  expect(second.downstream).toEqual({ beliefs: [], tickets: [], unlisted: 0, isComplete: true })
  // The inference rests on the pull request as well. It stands under both, and what each reading used stays its own.
  const change = await provenanceOf(pull("webLimit"))
  expect([first, change].map(({ downstream }) => downstream.beliefs.map(({ belief }) => belief.ref))).toEqual([[inferred], [inferred]])
  expect([first, second, change].map(({ usage }) => [totalCalls(usage), inputTokens(usage)])).toEqual([[1, 100], [1, 100], [1, 100]])
})

test("an admission that held nothing has attempts and usage, and neither a capture nor a Belief", async () => {
  const answer = await provenanceOf(pull("uncovered"))
  expect(answer).toMatchObject({ processing: { state: "empty" }, capture: null, direct: { beliefs: [], tickets: [] }, downstream: { beliefs: [], tickets: [], isComplete: true }, missing: [] })
  expect([answer.attempts.length, totalCalls(answer.usage)]).toEqual([1, 1])
})

test("what failed before its content was read has no operation, no run and no invented capture", async () => {
  const answer = await provenanceOf(pull("webFix"))
  expect(answer).toMatchObject({ record: pull("webFix"), processing: { state: "failed", failure: { code: "unavailable" } }, operationId: null, attempts: [], capture: null, usage: [], missing: [], direct: { beliefs: [], tickets: [] } })
  expect(answer.processing!.attempts).toBeGreaterThan(0)
})

test("a failed reading shows its attempt without the refused answer, and a retry adds one", async () => {
  const failed = await provenanceOf(pull("importLimit"))
  expect(failed).toMatchObject({ processing: { state: "failed", failure: { code: "malformed_output" } }, capture: null, direct: { beliefs: [] } })
  expect(failed.attempts.map(({ status, failure }) => [status, failure?.code])).toEqual(failed.attempts.map(() => ["failed", "malformed_output"]))
  expect(JSON.stringify(failed)).not.toContain(PRIVATE)
  const [first, before] = [failed.attempts.length, totalCalls(failed.usage)]
  expect([first > 0, before >= first]).toEqual([true, true])
  // References of other records do not move with it.
  const elsewhere = await answered(pathOf(pull("webLimit")))

  isBroken = false
  const [owner, name] = repository.split("/")
  expect((await answered(`/api/integrations/github/repositories/${owner}/${name}/pull-requests/${pull("importLimit").number}/retry`, { method: "POST" })).status).toBe(200)
  await settle()
  const admitted = await provenanceOf(pull("importLimit"))
  expect(admitted.operationId).toBe(failed.operationId)
  expect(admitted.attempts.slice(0, first)).toEqual(failed.attempts)
  expect(admitted.attempts.slice(first).map(({ status }) => status)).toEqual(["completed"])
  expect([totalCalls(admitted.usage), inputTokens(admitted.usage)]).toEqual([before + 1, (before + 1) * 100])
  expect(totalCalls(admitted.usage)).toBe(admitted.attempts.reduce((total, { usage }) => total + totalCalls(usage), 0))
  expect(admitted).toMatchObject({ processing: { state: "admitted", attempts: 1 }, direct: { beliefs: [{ belief: { claim: "The import accepts 500 MB" } }] } })
  expect(await answered(pathOf(pull("webLimit")))).toEqual(elsewhere)
  calls = modelCalls
})

test("a conclusion leads to its reading once it was read, and its transcript leads back to the Ticket", async () => {
  const open = await provenanceOf({ ticketId })
  expect(open).toMatchObject({ record: { ticketId }, processing: null, operationId: null, attempts: [], capture: null, usage: [] })
  await conclude(app.interaction, ticketId)
  expect(await provenanceOf({ ticketId })).toMatchObject({ processing: { state: "pending", attempts: 0, failure: null, settledAt: null }, operationId: null, attempts: [], missing: [] })
  await app.interaction.processResolutions()
  calls = modelCalls
  const read = await provenanceOf({ ticketId })
  expect(read).toMatchObject({ record: { ticketId }, processing: { state: "admitted", attempts: 1, settledAt: expect.any(String) }, attempts: [{ status: "completed" }], missing: [] })
  expect(read.direct.beliefs.map(({ belief, isAdmitted }) => [belief.claim, isAdmitted]).toSorted()).toEqual(TWO_DEFAULTS.map(({ claim }) => [claim, true]).toSorted())
  expect(await provenanceOf({ sourceId: read.capture!.ref.source_id })).toEqual(read)
})

test("archiving and a retirement move no historical reference", async () => {
  const before = await provenanceOf(pull("webLimit"))
  await app.sources.setArchived(repository, true)
  const { ref } = before.direct.beliefs[0]!
  await historian(app).commit(ActorKind.Dream, "dream-1", [{ type: "retire", target: ref, reason: "It is no longer so" }])
  const after = await provenanceOf(pull("webLimit"))
  expect(after.direct.beliefs).toMatchObject([{ ref, belief: { ref: { ...ref, revision: 2 }, state: "retired" }, citations: before.direct.beliefs[0]!.citations, isAdmitted: true }])
  // The retired revision cites the capture as well. It is the same Belief and no second one.
  const unchanged = ({ record, operationId, attempts, capture, usage, downstream }: typeof before) => ({ record, operationId, attempts, capture, usage, downstream })
  expect(unchanged(after)).toEqual(unchanged(before))
})

test("exactly one subject is asked for, and one that does not exist is not found", async () => {
  const refused = ["", "?repository=a/b", "?number=1", "?document=a.md", "?version=1", `?ticketId=${ticketId}&sourceId=x`, `?ticketId=${ticketId}&number=1`, "?repository=a/b&number=1&document=a.md&version=1", "?repository=a/b&number=99999999999"]
  for (const query of refused) expect([query, (await answered(`/api/provenance${query}`)).status]).toEqual([query, 400])
  const unknown: Subject[] = [{ sourceId: "source-none" }, { ticketId: "none" }, { repository, number: 9_999 }, { repository: "other/one", number: 1 }, version(3), { document: "none.md", version: 1 }]
  for (const subject of unknown) expect([subject, (await answered(pathOf(subject))).status]).toEqual([subject, 404])
})

test("everyone gets the same answer without anything private, also from another process, and no model is asked", async () => {
  const restarted = await open(database.url)
  try {
    for (const subject of [pull("webLimit"), pull("importLimit"), pull("uncovered"), pull("webFix"), version(1), version(2), { ticketId }]) {
      const path = pathOf(subject)
      const { status, text } = await answered(path)
      expect([path, status, text.toLowerCase().includes(PRIVATE), text.includes("review-investigate"), text.includes("sk-simulated")]).toEqual([path, 200, false, false, false])
      expect(await answered(path, { member: "robin" })).toEqual({ status, text })
      expect(await answered(path, { from: restarted })).toEqual({ status, text })
    }
  } finally {
    await restarted.close()
  }
  expect(modelCalls).toBe(calls)
})

// The last test, because it takes records away.
test("a partial trace says what is missing instead of looking complete", async () => {
  const { db } = app.database
  const runOf = async (subject: Subject) => (await provenanceOf(subject)).attempts.at(-1)!.runId
  const [first, second] = [await runOf(version(1)), await runOf(version(2))]
  // One event in the middle, the start of a run, and a whole run.
  await db.execute(sql`delete from trace_events where run_id = ${first} and sequence = 1`)
  expect((await provenanceOf(version(1))).missing).toEqual([{ what: "run", id: first }])
  await db.execute(sql`delete from trace_events where run_id = ${second} and sequence = 0`)
  const headless = await provenanceOf(version(2))
  expect([headless.attempts, headless.missing]).toEqual([[], [{ what: "run", id: second }]])
  const { operationId } = await provenanceOf(pull("uncovered"))
  await db.execute(sql`delete from trace_events where run_id in (select run_id from trace_runs where task_id = ${operationId})`)
  await db.execute(sql`delete from trace_runs where task_id = ${operationId}`)
  expect(await provenanceOf(pull("uncovered"))).toMatchObject({ attempts: [], usage: [], missing: [{ what: "trace", id: operationId }] })
  // Evidence does not depend on the trace.
  expect(headless.direct.beliefs).toHaveLength(1)
})
