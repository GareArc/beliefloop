// The way from a frozen conclusion to a later question and back, with the services that a normal start binds: Runtime,
// Lifecycle, Memory, Investigator, Skeptic, candidates, Tickets, Human Provider, Trace, HTTP and PostgreSQL. SIMULATED: the
// encoder and the answers of the model, which the functions below write. The later answer first names the asserted rule
// only for the comparison, as a real one did, so the question has it only through the repair.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type BeliefRef, beliefKey, type EmbeddingModel, evidenceOf, type Judgment, type ModelMessage, ReadStatus, type Ticket } from "@beliefloop/contracts"
import type { JudgmentDetail, TicketTrace } from "@beliefloop/contracts/http"
import { CONCLUSIONS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { systemClock } from "../../src/shared/clock"
import { draft, prepared } from "../contract/examples"
import { FakeGitHub } from "../github"
import { ask, keyOf, recordsIn, seedAnswer } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { historian } from "./evidence-support"
import { conclude, discuss, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"
import type { ModelDefaults } from "../../src/infrastructure/models"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const WEB_RULE = "Attachments sent from the web editor are limited to 20 MB"
const WEB_CHANGE = "The upload configuration of the web editor allows attachments of 50 MB"
const MOBILE_CHANGE = "The upload configuration of the mobile app allows attachments of 50 MB"
const MOBILE_TEXT = "client: mobile-app\nmax_attachment_mb: 50\n"
const ANSWER = TWO_DEFAULTS[1]!.claim

const asksAbout = (seed: string, overrides: object) => ({ about: seed, ...ask({ question: "Is the higher limit intended?", reason: "Another limit is stated" }), evidence: [seed], ...overrides })

// SIMULATED judgment. `isRepair` is true for the one repair.
function investigate(messages: ModelMessage[], isRepair: boolean): object {
  const seeds = recordsIn(messages).filter(({ key }) => /^S\d+$/.test(key))
  const results = [...new Map(seeds.map(({ key, claim }) => [key as string, claim as string]))].map(([seed, claim]) => {
    const asks = (evidence: string[], question: object) => seedAnswer(seed, { comparison: "different", rationale: "The change departs from the stated limit", evidence, questions: [asksAbout(seed, question)] })
    if (claim === WEB_CHANGE) return asks([seed], { against: keyOf(messages, WEB_RULE) })
    if (claim !== MOBILE_CHANGE) return seedAnswer(seed)
    const answer = keyOf(messages, ANSWER)
    return isRepair ? asks([seed, answer], { against: answer }) : asks([seed, answer], {})
  })
  return { results }
}
function review(messages: ModelMessage[]): object {
  const isLater = recordsIn(messages).some(({ key, claim }) => key === "S1" && claim === MOBILE_CHANGE)
  const records = (isLater ? [MOBILE_CHANGE, ANSWER] : [WEB_CHANGE, WEB_RULE]).map(claim => keyOf(messages, claim))
  return { verdict: "stands", rationale: "The change departs from the rule", evidence: records, link: { kind: "departs_from_rule", records } }
}

let calls = 0
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    calls += 1
    const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
    const system = messages.filter(({ role }) => role === "system").map(({ content }) => content).join("\n")
    const rest = messages.filter(({ role }) => role !== "system") as ModelMessage[]
    const text = rest.map(({ content }) => content).join("\n")
    const nothing = () => ({ results: [...new Set(recordsIn(rest).flatMap(({ key }) => (/^S\d+$/.test(key) ? [key] : [])))].map(seed => seedAnswer(seed)) })
    const reply = /You plan/.test(system)
      ? { seeds: [] }
      : /You investigate changes/.test(system)
        ? investigate(rest, text.includes("An earlier answer could not be accepted"))
        : /You look for conflicts/.test(system)
          ? nothing()
          : /Decide whether the new question only repeats/.test(system)
            ? { asks: "Whether it is intended", closest: null, full_answer: null, left_open: null, verdict: "distinct", why: "Another product" }
            : /You make the last check/.test(system)
              ? review(rest)
              : { beliefs: text.includes(CONCLUSIONS.scoped.text) ? TWO_DEFAULTS : [] }
    return Response.json({
      model: "served",
      choices: [{ message: { role: "assistant", content: JSON.stringify(reply) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
  },
})

let ahead = 0
const clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let first: Ticket
let later: Ticket
const refs = {} as Record<"rule" | "change" | "mobile" | "answer", BeliefRef>

const open = (modelDefaults: ModelDefaults, encoder: Pick<EmbeddingModel, "space" | "embed"> = encoderA()) =>
  compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { identity: SIMULATED_IDENTITY, log: () => {}, clock, modelDefaults, encoder, github: new FakeGitHub([]) })

async function get<T>(from: Application, path: string): Promise<T> {
  const response = await from.api.request(path)
  if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`)
  return response.json() as Promise<T>
}

// Investigates what is new, waits for the quiet window and publishes. Gives the Ticket that this led to.
async function publishNext(): Promise<Ticket> {
  const known = new Set((await app.interaction.list()).findings.map(({ ticket }) => ticket.id))
  await app.investigations.runtime.drain()
  ahead += DEFAULT_SETTINGS.candidates.quietMs
  expect(await app.investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0 })
  const found = (await app.interaction.list()).findings.map(({ ticket }) => ticket).filter(({ id }) => !known.has(id))
  expect(found).toHaveLength(1)
  return found[0]!
}

// The records of the time before a question had to name its other side: one is about a rule that its Basis leaves out,
// and one is about an inference and shares its evidence.
const OLD = "investigate-before"
let old: Judgment
const reason = "The change departs from the rule"

beforeAll(async () => {
  database = await createEmptyDatabase()
  app = await open(simulatedModels(vendor.url.href.replace(/\/$/, "/v1")))
  const history = historian(app)
  const admit = async (name: keyof typeof refs, text: string, locator: string, content: Parameters<typeof draft>[0]) => {
    const basis = { source_refs: [{ source_id: `S-${name}`, locator }], premise_refs: [], reason: "The line says so" }
    const { changes } = await history.commit(ActorKind.Provider, `admit-${name}`, [{ type: "create", draft: draft({ aspect: "Attachment limit", ...content, basis }) }], [prepared(`S-${name}`, text)])
    refs[name] = changes[0]!.belief
  }
  await admit("rule", "Upload rules\nThe web editor sends up to 20 MB.\n", "L2", { subject: "Web editor", claim: WEB_RULE, kind: "asserted" })
  await admit("change", "client: web-editor\nmax_attachment_mb: 50\n", "L2", { subject: "Web editor", claim: WEB_CHANGE })
  first = await publishNext()
  await discuss(app.interaction, first.id)
  await conclude(app.interaction, first.id)
  const [processed] = await app.interaction.processResolutions()
  if (processed?.admission?.status !== "admitted") throw new Error(JSON.stringify(processed))
  refs.answer = processed.admission.commit.changes[1]!.belief
  await app.investigations.runtime.drain()
  await admit("mobile", MOBILE_TEXT, "L2", { subject: "Mobile app", claim: MOBILE_CHANGE })
  later = await publishNext()

  const { rule, change } = refs
  await history.judge(OLD, [rule, change], reads => {
    old = {
      results: [{
        seed: change,
        status: "covered",
        outputs: [
          { type: "review", classification: "difference", intent: { target: { ref: rule }, question: "Does the rule still hold?", reason, delivery: "board" }, basis: { source_refs: [], premise_refs: [change], reason }, reads: reads(change, rule) },
          { type: "inferred", draft: draft({ claim: "The web editor departs from its rule", kind: "inferred", basis: { source_refs: [], premise_refs: [change, rule], reason } }), reads: reads(change, rule) },
          { type: "review", classification: "difference", intent: { target: { outputIndex: 1 }, question: "Is it intended?", reason, delivery: "board" }, reads: [] },
        ],
      }],
    }
    return old
  })
})
afterAll(async () => {
  await app.close()
  await database.drop()
  await vendor.stop(true)
})

const judgmentOf = async ({ candidate }: Ticket, from = app) => {
  const found = await from.investigations.reader.findJudgment(candidate.operationId)
  if (found.status !== ReadStatus.Ok) throw new Error(found.status)
  return found.value.record
}

test("the later question adopts the exact assertion of the conclusion and the change, each with its read", async () => {
  const record = await judgmentOf(later)
  const { basis, reads } = evidenceOf(record, later.candidate.output)
  expect(basis.premise_refs).toEqual([refs.mobile, refs.answer])
  expect(later).toMatchObject({ target: refs.mobile, classification: "difference", basis, reads })
  const { events } = await app.investigations.reader.resolve({ ticketId: later.id })
  const opened = reads.map(read => events.find(({ runId, sequence }) => runId === read.runId && sequence === read.sequence)!.data as any).map(({ output }) => output.value)
  expect(opened.map(({ id }) => ({ belief_id: id }))).toEqual([refs.mobile, refs.answer])
  const outcome = events.find(({ runId, data }) => runId === reads[0]!.runId && (data as any).operation === "investigation.outcome")!.data as any
  expect(Object.values(outcome.input.repaired).flat().join()).toContain('"against" is missing')
})

test("the Ticket leads to the original change and to the words that a person confirmed, and the first Ticket to this use", async () => {
  const trace = await get<TicketTrace>(app, `/api/tickets/${later.id}/trace`)
  expect(trace.missing).toEqual([])
  expect(trace.roots).toEqual([refs.mobile, refs.answer])
  const words = await Promise.all([refs.mobile, refs.answer].map(async ref => {
    const [cited] = trace.nodes.find(node => beliefKey(node.ref) === beliefKey(ref))!.sources
    const read = await app.core.readSource(cited!)
    return read.status === ReadStatus.Ok ? new TextDecoder().decode(read.value.bytes).replace(/^> /, "").trim() : read.status
  }))
  expect(words).toEqual(["max_attachment_mb: 50", CONCLUSIONS.scoped.text])
  const { conclusion } = (await app.interaction.get(first.id) as any).value.resolution
  expect(words[1]).toBe(conclusion)

  const { reuse } = await get<TicketTrace>(app, `/api/tickets/${first.id}/trace`)
  expect(reuse).toMatchObject([{ belief: refs.answer, operationId: later.candidate.operationId, ticketId: later.id }])
  const back = await app.investigations.reader.resolve({ ticketId: later.id })
  expect(back.tickets.map(({ ticket }) => ticket.id).sort()).toEqual([first.id, later.id].sort())
  expect(back.unavailable).toEqual([])
  const detail = await get<JudgmentDetail>(app, `/api/judgments/${later.candidate.operationId}`)
  expect(detail.results.flatMap(({ outputs }) => outputs)).toMatchObject([{ ticketId: later.id, premises: [refs.mobile, refs.answer] }])
})

test("an old judgment keeps every byte and its evidence, although it says less than a new one would", async () => {
  const found = await app.investigations.reader.findJudgment(OLD)
  if (found.status !== ReadStatus.Ok) throw new Error(found.status)
  expect(found.value.record).toEqual({ operationId: OLD, ...old })
  // Nothing is added to it afterwards.
  expect([0, 1, 2].map(outputIndex => evidenceOf(found.value.record, { resultIndex: 0, outputIndex }).basis.premise_refs)).toEqual([[refs.change], [refs.change, refs.rule], [refs.change, refs.rule]])
})

test("everything reads the same after a restart with every model disabled, and without a call", async () => {
  const read = async (from: Application) =>
    JSON.stringify([
      await judgmentOf(first, from),
      await judgmentOf(later, from),
      await from.investigations.reader.findJudgment(OLD),
      ...(await Promise.all([first, later].map(({ id }) => from.investigations.reader.resolve({ ticketId: id })))),
      ...(await Promise.all([`/api/tickets/${first.id}/trace`, `/api/tickets/${later.id}/trace`, `/api/judgments/${later.candidate.operationId}`, `/api/judgments/${OLD}`].map(path => get(from, path)))),
    ])
  const [before, asked] = [await read(app), calls]
  const refuse = async (): Promise<never> => {
    throw new Error("Every model is disabled")
  }
  const replay = await open(simulatedModels("http://127.0.0.1:9/v1", "NO_SUCH_KEY"), { space: encoderA().space, embed: refuse })
  try {
    expect(replay.models.missingSecrets).toEqual(["NO_SUCH_KEY"])
    expect(await read(replay)).toBe(before)
  } finally {
    await replay.close()
  }
  expect(calls).toBe(asked)
})
