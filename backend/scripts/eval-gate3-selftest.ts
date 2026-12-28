// SIMULATED model, real databases and composition. Shows that the runner reaches the end of every path and that the
// scorer notices wrong behaviour. The functions below write every extraction, judgment and review for the development
// group, so nothing here says anything about cognition.
import type { ModelMessage } from "@beliefloop/contracts"
import { loadExpectations } from "../evals/expectations"
import { loadInputs } from "../evals/scenario"
import { SimulatedEmbedding } from "../tests/doubles/model"
import { extracted } from "../tests/ingestion-harness"
import { ask, keyOf, recordsIn, seedAnswer } from "../tests/investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../tests/simulated-services"
import { DEFAULT_SETTINGS } from "../src/composition"
import { invalidIn } from "./eval-gate3-aborted"
import { type Refusal, startForwarder } from "./eval-gate3-forwarder"
import { replayState } from "./eval-gate3-replay"
import { changedSettings, dropState, type Plan, runRepetition, settingsFor, type StateRecord, WORLDS } from "./eval-gate3-run"
import { scoreRepetition } from "./eval-gate3-score"

export const DEVELOPMENT = "gate3/development"
const QUIET_MS = 200

const WEB_RULE = "Attachments sent from the web editor are limited to 20 MB."
const MOBILE_RULE = "Attachments sent from the mobile app are limited to 20 MB."
const WEB_CHANGE = "The upload configuration of the web editor allows attachments of 50 MB"
const MOBILE_CHANGE = "The upload configuration of the mobile app allows attachments of 50 MB"
const THUMBNAILS = "The thumbnail component writes with quality 75"
const RAISED = "The mobile app may send attachments of up to 50 MB"
const KEPT = "The mobile app may send attachments of up to 20 MB"
const STATED = [RAISED, KEPT]

type Behaviour = "follows the feedback" | "ignores the feedback" | "asks the same in every world" | "says nothing"
type Case = { name: string; behaviour: Behaviour; change?: (records: StateRecord[]) => StateRecord[]; expected: string[] }

const PEOPLE = "people were asked as expected"
const EVIDENCE = "one decision rests on all required evidence"
const TRACED = "the trace of the resolved Ticket shows the reuse"
const CASES: Case[] = [
  { name: "a model that follows the feedback", behaviour: "follows the feedback", expected: [] },
  {
    name: "a search hit that nobody adopts",
    behaviour: "ignores the feedback",
    expected: [`a: adoption`, `a: decision`, `a: ${PEOPLE}`, `a: ${TRACED}`, `b: adoption`, `b: decision`, `b: ${PEOPLE}`, `b: ${TRACED}`, `case-outside-the-answer: ${EVIDENCE}`, `case-outside-the-answer: ${PEOPLE}`],
  },
  { name: "a canned answer", behaviour: "asks the same in every world", expected: [`a: decision`, `a: ${PEOPLE}`] },
  {
    name: "a model that says nothing",
    behaviour: "says nothing",
    expected: [`a: adoption`, `a: decision`, `a: ${TRACED}`, `b: adoption`, `b: decision`, `b: ${PEOPLE}`, `b: ${TRACED}`, `case-outside-the-answer: decision`, `case-outside-the-answer: ${EVIDENCE}`, `case-outside-the-answer: ${PEOPLE}`],
  },
  {
    name: "another Belief than the asserted one",
    behaviour: "follows the feedback",
    change: records => records.map(adoptAnotherBelief),
    expected: [`a: adoption`, `a: decision`, `a: ${TRACED}`, `b: adoption`, `b: decision`, `b: ${PEOPLE}`, `b: ${TRACED}`, `case-outside-the-answer: ${EVIDENCE}`, `case-outside-the-answer: ${PEOPLE}`],
  },
  {
    name: "a world that started from other cognition",
    behaviour: "follows the feedback",
    change: records => records.map(record => (record.name === "b" ? { ...record, identity: { ...record.identity!, core: { tables: {}, hash: "other" } } } : record)),
    expected: ["group: the three worlds start from identical databases"],
  },
]

// The judgments and Tickets then name an ID that nothing has, where they named what the feedback became.
function adoptAnotherBelief(record: StateRecord): StateRecord {
  const formed = record.commits.filter(({ commit }) => commit.operation_id === record.feedback?.operationId).flatMap(({ beliefs }) => beliefs)
  const ids = new Set(formed.map(({ id }) => id))
  const moved = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_, item) => (ids.has(item?.belief_id) ? { belief_id: `${item.belief_id}-other` } : item))
  return {
    ...record,
    runs: record.runs.map(run => ({ ...run, events: run.events.map(event => (event.name === "judgment.recorded" ? moved(event) : event)) })),
    tickets: record.tickets.map(({ ticket, ...rest }) => ({ ...rest, ticket: moved(ticket) })),
  }
}

function extract(prompt: string, texts: Record<string, string>): object[] {
  const stating = (text: string, quote: string, overrides: object) => extracted({ aspect: "Attachment limit", ...overrides, evidence: [{ lines: `L${text.split("\n").indexOf(quote) + 1}`, quote }] })
  // Each capture is known by its first line. The feedback comes in a conversation, whose conclusion is its last turn.
  const isAbout = (id: string) => prompt.includes(texts[id]!.split("\n")[0]!)
  const inDiff = (id: string, quote: string, subject: string, claim: string) => (isAbout(id) ? [stating(texts[id]!, quote, { subject, claim, kind: "observed", scope: `${subject}, as merged` })] : [])
  const [, conclusion] = /\n(?:L\d+\W+)?> (Attachments from the web editor[^\n]*)\s*$/.exec(prompt.trimEnd()) ?? []
  const reply = conclusion ?? ["both-raised", "both-kept", "web-only"].map(name => texts[name]!).find(text => prompt.includes(text))
  if (reply) {
    // Five lines of metadata, then two for each of the four turns.
    const evidence = [{ lines: "L13", quote: reply }]
    return [extracted({ subject: "Mobile app", aspect: "Attachment limit", claim: reply === texts["both-raised"] ? RAISED : KEPT, scope: "The mobile app", evidence })]
  }
  if (isAbout("D-01")) {
    return [
      stating(texts["D-01"]!, WEB_RULE, { subject: "Web editor", claim: WEB_RULE, scope: "The web editor" }),
      stating(texts["D-01"]!, MOBILE_RULE, { subject: "Mobile app", claim: MOBILE_RULE, scope: "The mobile app" }),
    ]
  }
  return [
    ...inDiff("D-02", "+max_attachment_mb: 50", "Web editor", WEB_CHANGE),
    ...inDiff("D-03", "+max_attachment_mb: 50", "Mobile app", MOBILE_CHANGE),
    ...inDiff("D-04", "+quality: 75", "Thumbnails", THUMBNAILS),
  ]
}

const questionAbout = (change: string, rule: string) => `Is "${change}" intended, although "${rule}"?`

function investigate(messages: ModelMessage[], behaviour: Behaviour): object {
  const shown = recordsIn(messages)
  const isShown = (claim: string) => shown.some(record => record.claim === claim)
  const against = (seed: string, change: string, rule: string) => {
    const evidence = [seed, keyOf(messages, rule)]
    return seedAnswer(seed, { comparison: "different", rationale: "The change departs from it", evidence, questions: [{ about: seed, evidence, ...ask({ question: questionAbout(change, rule) }) }] })
  }
  const seeds = new Map(shown.filter(({ key }) => /^S\d+$/.test(key)).map(({ key, claim }) => [key as string, claim as string]))
  const results = [...seeds].map(([seed, claim]) => {
    if (claim === WEB_CHANGE && isShown(WEB_RULE)) return against(seed, WEB_CHANGE, WEB_RULE)
    if (claim !== MOBILE_CHANGE || behaviour === "says nothing") return seedAnswer(seed)
    const stated = STATED.find(isShown)
    if (!stated || behaviour === "ignores the feedback") return against(seed, MOBILE_CHANGE, MOBILE_RULE)
    if (stated === KEPT || behaviour === "asks the same in every world") return against(seed, MOBILE_CHANGE, stated)
    const rule = keyOf(messages, stated)
    return seedAnswer(seed, { comparison: "consistent", rationale: "The change follows the statement", evidence: [seed, rule], rule })
  })
  return { results }
}

function review(messages: ModelMessage[]): object {
  const text = messages.map(({ content }) => String(content)).join("\n")
  const unescaped = text.replaceAll('\\"', '"')
  const pairs = [WEB_CHANGE, MOBILE_CHANGE].flatMap(change => [WEB_RULE, MOBILE_RULE, ...STATED].map(rule => [change, rule] as const))
  const [change, rule] = pairs.find(([change, rule]) => unescaped.includes(questionAbout(change, rule)))!
  const records = [keyOf(messages, change), keyOf(messages, rule)]
  return { verdict: "stands", rationale: "The change departs from the rule", evidence: records, link: { kind: "departs_from_rule", records } }
}

// `credit` is how many answers the account can pay for.
function startVendor(texts: Record<string, string>, behaviour: Behaviour, credit = Number.POSITIVE_INFINITY) {
  const isSystem = ({ role }: { role: string }) => role === "system"
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (credit-- <= 0) return Response.json({ error: { message: "Insufficient Balance" } }, { status: 402 })
      const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
      const system = messages.filter(isSystem).map(({ content }) => content).join("\n")
      const rest = messages.filter(message => !isSystem(message)) as ModelMessage[]
      const seeds = () => [...new Set(recordsIn(rest).flatMap(({ key }) => (/^S\d+$/.test(key) ? [key as string] : [])))]
      const replies: [RegExp, () => object][] = [
        [/You plan/, () => ({ seeds: [] })],
        [/You investigate changes/, () => investigate(rest, behaviour)],
        [/You look for conflicts/, () => ({ results: seeds().map(seed => seedAnswer(seed)) })],
        [/You make the last check/, () => review(rest)],
        [/(?:)/, () => ({ beliefs: extract(rest.map(({ content }) => content).join("\n"), texts) })],
      ]
      const [, reply] = replies.find(([pattern]) => pattern.test(system))!
      return Response.json({
        model: "simulated",
        choices: [{ message: { role: "assistant", content: JSON.stringify(reply()) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
    },
  })
}

export type SelftestResult = { name: string; expected: string[]; found: string[]; passed: boolean }

export async function selftest(say: (line: string) => void = () => {}): Promise<SelftestResult[]> {
  process.env[SIMULATED_KEY] = "sk-simulated"
  const [inputs, expectations] = [await loadInputs(DEVELOPMENT), await loadExpectations(DEVELOPMENT)]
  const { counterfactual, cases } = expectations
  const { known, incoming, worlds } = counterfactual
  const texts = { ...Object.fromEntries(inputs.captures.map(({ source, bytes }) => [source.id, new TextDecoder().decode(bytes)])), ...inputs.replies }
  const settings = settingsFor(QUIET_MS)
  const plan: Plan = {
    group: "development",
    evidence: "SIMULATED",
    isLocked: false,
    sha: "selftest",
    isClean: false,
    inputs: {},
    modelsHash: "simulated",
    quietMs: QUIET_MS,
    changedSettings: changedSettings(settings),
    branches: [...WORLDS.map(name => ({ name, known, incoming, reply: worlds[name].reply })), ...cases.map(({ id, known, incoming, reply }) => ({ name: `case-${id}`, known, incoming, reply }))],
  }
  const encoder = new SimulatedEmbedding({ dimensions: 384 })
  const prefix = `gate3_selftest_${crypto.randomUUID().slice(0, 8)}`
  const ran = new Map<Behaviour, { records: StateRecord[]; replays: Awaited<ReturnType<typeof replayState>>[] }>()

  async function runWith(behaviour: Behaviour, index: number, credit?: number) {
    const vendor = startVendor(texts, behaviour, credit)
    const modelsYaml = simulatedModels(vendor.url.href.replace(/\/$/, ""))
    const forwarder = startForwarder(modelsYaml)
    try {
      const records = await runRepetition({ plan, inputs, settings, forwarder, encoder, prefix: `${prefix}_${index}`, parallel: 2, save: async () => {}, say })
      const replays = []
      const withoutKey = modelsYaml.replaceAll(SIMULATED_KEY, "GATE3_NO_KEY")
      for (const record of records) replays.push(await replayState(record, records.find(({ name }) => name === record.origin?.name) ?? null, inputs, settings, withoutKey, encoder.space))
      for (const { databases } of records) await dropState(databases.core)
      return { records, replays, refusal: forwarder.refusal(), refused: forwarder.calls.filter(({ status }) => status === 402).length }
    } finally {
      await forwarder.stop()
      await vendor.stop(true)
    }
  }

  const behaviours = [...new Set(CASES.map(({ behaviour }) => behaviour))]
  for (const [index, behaviour] of behaviours.entries()) ran.set(behaviour, await runWith(behaviour, index))
  const aborted = await runWith("follows the feedback", behaviours.length, CREDIT)
  return [stopsAtRefusal(aborted, plan), ...CASES.map(({ name, behaviour, change = records => records, expected }) => {
    const { records, replays } = ran.get(behaviour)!
    const { group, states } = scoreRepetition(change(records), expectations, inputs.replies, replays)
    const failed = [["group", group] as const, ...states.map(({ name, checks }) => [name, checks] as const)].flatMap(([state, checks]) =>
      checks.filter(({ passed }) => passed !== true).map(check => ({ name: `${state}: ${check.name}`, detail: check.detail })),
    )
    for (const { name: check, detail } of failed) if (!expected.includes(check)) say(`${name}: ${check}: ${detail}`)
    const found = failed.map(({ name }) => name).sort()
    return { name, expected, found, passed: JSON.stringify(found) === JSON.stringify([...expected].sort()) }
  })]
}

// Enough for one prepared state and not for the other one.
const CREDIT = 12
// One call for each run that can be under way when the first one is refused.
const UNDER_WAY = 2 * DEFAULT_SETTINGS.concurrentRuns
function stopsAtRefusal({ records, refusal, refused }: { records: StateRecord[]; refusal: Refusal | null; refused: number }, { branches }: Plan): SelftestResult {
  const invalid = invalidIn(records, branches, true)
  const found = [
    ...(refusal ? [] : ["the runner saw no refusal"]),
    ...(refused > UNDER_WAY ? [`${refused} calls were refused`] : []),
    ...records.flatMap(({ name, steps }) => steps.filter(({ startedAt }) => refusal && startedAt > refusal.at).map(({ step }) => `${name} went on with ${step}`)),
    ...branches.filter(({ name }) => !invalid.has(name)).map(({ name }) => `${name} counts as valid`),
  ]
  return { name: "a vendor that stops for lack of credit", expected: [], found, passed: found.length === 0 }
}
