// A question that names a change, from the investigation to the public trace of its Ticket and after a restart, with the
// services that a normal start binds. SIMULATED: the encoder and the answers of the model, which the functions below write.
// They cite what the recorded question pr80-1-35 cited: the pull request as a whole, and no line of it.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type Basis, type BeliefDraft, type BeliefRef, type EmbeddingModel, evidenceOf, type ModelMessage, ReadStatus, type SourceRef, type Ticket } from "@beliefloop/contracts"
import type { SourceFragment, TicketTrace } from "@beliefloop/contracts/http"
import { DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { systemClock } from "../../src/shared/clock"
import { draft, prepared } from "../contract/examples"
import { FakeGitHub } from "../github"
import { ask, keyOf, recordsIn, seedAnswer } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { historian } from "./evidence-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"
import type { ModelDefaults } from "../../src/infrastructure/models"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const RULE = "The 20 MB size limit of the mobile app exists because the virus scanner loads a whole file into memory"
const CHANGE = "The pull request raises the attachment limit of the mobile app to 50 MB"
const CONCLUSION = "I did not find a memory budget of the virus scanner for a whole file above 20 MB"
const [RULES, PR] = ["S-rules", "S-pull-46"]
const LINES: SourceRef = { source_id: PR, locator: "L6-L7" }

const fragmentIn = (messages: ModelMessage[], words: string) => recordsIn(messages).find(({ key, text }) => key.startsWith("F") && text.includes(words))?.key as string
const whole = (messages: ModelMessage[]) => [fragmentIn(messages, "# Upload rules"), fragmentIn(messages, "+++ b/")]

function investigate(messages: ModelMessage[]): object | null {
  const seeds = [...new Map(recordsIn(messages).filter(({ key }) => /^S\d+$/.test(key)).map(({ key, claim }) => [key as string, claim as string]))]
  if (seeds.some(([, claim]) => claim === CONCLUSION) && whole(messages).includes(undefined as never)) return null
  const asks = (seed: string) => {
    const question = { about: seed, against: keyOf(messages, RULE), ...ask({ question: "Was the scanner assessed for 50 MB?", reason: "Pull request 46 raises the limit to 50 MB" }), evidence: [seed, ...whole(messages)] }
    return seedAnswer(seed, { comparison: "different", rationale: "The change exceeds the limit", questions: [question] })
  }
  return { results: seeds.map(([seed, claim]) => (claim === CONCLUSION ? asks(seed) : seedAnswer(seed))) }
}
const review = (messages: ModelMessage[]) => ({ verdict: "stands", rationale: "The change exceeds the limit", evidence: [], link: { kind: "depends_on", records: [keyOf(messages, RULE), whole(messages)[1]] } })

let calls = 0
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    calls += 1
    const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
    const system = messages.filter(({ role }) => role === "system").map(({ content }) => content).join("\n")
    const rest = messages.filter(({ role }) => role !== "system") as ModelMessage[]
    const seeds = [...new Set(recordsIn(rest).flatMap(({ key }) => (/^S\d+$/.test(key) ? [key as string] : [])))]
    const reply = /You plan/.test(system)
      ? { seeds: [] }
      : /You investigate changes/.test(system)
        ? investigate(rest)
        : /You make the last check/.test(system)
          ? review(rest)
          : { results: seeds.map(seed => seedAnswer(seed)) }
    const reads = ["D1", "D2"].map(source => ({ id: `call-${source}`, type: "function", function: { name: "read_source", arguments: JSON.stringify({ seeds, input: { source } }) } }))
    return Response.json({
      model: "served",
      choices: [{ message: { role: "assistant", content: reply && JSON.stringify(reply), ...(!reply && { tool_calls: reads }) }, finish_reason: reply ? "stop" : "tool_calls" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
  },
})

let ahead = 0
const clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let ticket: Ticket
let old: Ticket
let seed: BeliefRef
let rule: BeliefRef

const open = (modelDefaults: ModelDefaults, encoder: Pick<EmbeddingModel, "space" | "embed"> = encoderA()) =>
  compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { identity: SIMULATED_IDENTITY, log: () => {}, clock, modelDefaults, encoder, github: new FakeGitHub([]) })

async function get<T>(from: Application, path: string): Promise<T> {
  const response = await from.api.request(path)
  if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`)
  return response.json() as Promise<T>
}

beforeAll(async () => {
  database = await createEmptyDatabase()
  app = await open(simulatedModels(vendor.url.href.replace(/\/$/, "/v1")))
  const history = historian(app)
  const admit = async (kind: ActorKind, id: string, content: Partial<BeliefDraft>, basis: Omit<Basis, "reason">, source?: ReturnType<typeof prepared>) => {
    const record = draft({ subject: "Mobile app", aspect: "Attachment limit", ...content, basis: { ...basis, reason: "It says so" } })
    return (await history.commit(kind, id, [{ type: "create", draft: record }], source && [source])).changes[0]!.belief
  }
  rule = await admit(ActorKind.Provider, "admit-rules", { claim: RULE, kind: "asserted" }, { source_refs: [{ source_id: RULES, locator: "L4" }], premise_refs: [] }, prepared(RULES, DOCUMENTS.rule.text))
  await admit(ActorKind.Provider, "admit-pull", { claim: CHANGE }, { source_refs: [LINES], premise_refs: [] }, prepared(PR, PULL_REQUESTS.mobileLimit.diff, { media_type: "text/x-diff" }))
  // It names both captures as a whole, and no premise states the change.
  seed = await admit(ActorKind.Investigator, "conclude", { claim: CONCLUSION, kind: "inferred" }, { source_refs: [{ source_id: RULES }, { source_id: PR }], premise_refs: [rule] })
  await app.investigations.runtime.drain()
  ahead += DEFAULT_SETTINGS.candidates.quietMs
  expect(await app.investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0 })
  const { findings } = await app.interaction.list()
  expect(findings).toHaveLength(1)
  ticket = findings[0]!.ticket

  // A Ticket from before: its evidence is the conclusion alone.
  const reason = "The change exceeds the limit"
  await history.judge("investigate-before", [seed], reads => ({
    results: [{ seed, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: { target: { ref: seed }, question: "Is it enough?", reason, delivery: "board" }, basis: { source_refs: [], premise_refs: [seed], reason }, reads: reads(seed) }] }],
  }))
  old = (await history.review("investigate-before", { resultIndex: 0, outputIndex: 0 }, [seed], "approve", reason))!
})
afterAll(async () => {
  await app.close()
  await database.drop()
  await vendor.stop(true)
})

test("the proposal and the published Ticket both name the changed lines, by reads of their own runs", async () => {
  const judged = await app.investigations.reader.findJudgment(ticket.candidate.operationId)
  if (judged.status !== ReadStatus.Ok) throw new Error(judged.status)
  const proposed = evidenceOf(judged.value.record, ticket.candidate.output)
  for (const { basis, reads } of [proposed, ticket]) {
    expect(basis.premise_refs).toEqual([seed, rule])
    expect(basis.source_refs).toEqual([{ source_id: RULES }, { source_id: PR }, LINES])
    expect(reads.length).toBeGreaterThanOrEqual(5)
  }
})

test("the public trace leads to the changed line and to the rule, and nothing is missing", async () => {
  const trace = await get<TicketTrace>(app, `/api/tickets/${ticket.id}/trace`)
  expect(trace.missing).toEqual([])
  expect(trace.roots).toEqual([seed, rule])
  const cited = trace.sources.filter(({ ref }) => ref.locator !== undefined)
  expect(cited.map(({ ref }) => ref)).toEqual([LINES, { source_id: RULES, locator: "L4" }])
  const shown = await Promise.all(cited.map(({ ref }) => get<SourceFragment>(app, `/api/sources/${ref.source_id}/fragment?locator=${ref.locator}&context=0`)))
  expect(shown.map(({ lines }) => lines.map(({ text }) => text))).toEqual([
    ["-max_attachment_mb: 20", "+max_attachment_mb: 50"],
    ["The limits exist because the virus scanner loads a whole file into memory."],
  ])
})

test("both Tickets read the same after a restart without a model, and the old one gains nothing", async () => {
  const read = async (from: Application) =>
    JSON.stringify(
      await Promise.all(
        [ticket, old].flatMap(({ id, candidate }) => [
          from.interaction.get(id),
          from.investigations.reader.findJudgment(candidate.operationId),
          from.investigations.reader.resolve({ ticketId: id }),
          get(from, `/api/tickets/${id}/trace`),
          get(from, `/api/judgments/${candidate.operationId}`),
        ]),
      ),
    )
  const [before, asked] = [await read(app), calls]
  const refuse = async (): Promise<never> => {
    throw new Error("Every model is disabled")
  }
  const replay = await open(simulatedModels("http://127.0.0.1:9/v1", "NO_SUCH_KEY"), { space: encoderA().space, embed: refuse })
  try {
    expect(await read(replay)).toBe(before)
  } finally {
    await replay.close()
  }
  expect(calls).toBe(asked)
  const { sources } = await get<TicketTrace>(app, `/api/tickets/${old.id}/trace`)
  expect(sources.map(({ ref }) => ref)).not.toContainEqual(LINES)
})
