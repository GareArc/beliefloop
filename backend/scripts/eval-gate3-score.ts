// Evaluator only. Scores the records of eval-gate3-run.ts against the fixed expectations, without a model and without a
// database. `checkWorld` in evals/expectations.ts makes the decisive check of each world and is used as it is. What this
// file adds, and why, is in evals/gate3/README.md. Nothing that feeds a model may import it.
import {
  ActorKind,
  type Belief,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  type CommitFeedEntry,
  evidenceOf,
  type Judgment,
  JudgmentRecord,
  OutputType,
  parseLocator,
  referencesIn,
  refOf,
  SeedStatus,
  type Ticket,
  type TraceEvent,
  TraceEventName,
} from "@beliefloop/contracts"
import { checkWorld, ExpectedAction, type Expectations, Stage, type World } from "../evals/expectations"
import { runsLocally } from "../src/infrastructure/models"
import { breakDownUsage, type UsageLine } from "../src/modules/trace"
import { evidenceBehind, type RunRecord, type StateRecord, WORLDS } from "./eval-gate3-run"

// `passed` is null if the run gave no occasion to check it. That is no pass.
export type Check = { name: string; passed: boolean | null; detail: string }
export type StateScore = {
  name: string
  // What the Investigator recorded about the incoming change, and what people saw of it.
  judged: ExpectedAction | null
  published: { id: string; proposer: string; classification: string; question: string; restsOnReply: boolean; restsOnIncoming: boolean }[]
  // For a person who compares the reply, the adopted claims and the written reasons.
  formed: Pick<Belief, "kind" | "claim" | "scope">[]
  adopted: string[]
  reasons: string[]
  checks: Check[]
}
export type Totals = { model: string; role: string; calls: number; failed: number; unfinished: number; tokens: UsageLine["tokens"] }
export type RepetitionScore = { group: Check[]; states: StateScore[]; usage: Totals[]; passed: boolean }

// What eval-gate3-replay.ts found when it read one state again. `wrong` names everything that was not as recorded.
export type ReplayResult = { state: string; judgments: number; beliefs: number; fragments: number; captures: number; tickets: number; wrong: string[] }

const check = (name: string, passed: boolean | null, detail = ""): Check => ({ name, passed, detail })
const unique = <T>(values: T[]) => [...new Set(values)]

// ---- Reading a record

const judgmentsIn = (runs: RunRecord[]) =>
  runs.flatMap(({ actor, events }) => events.filter(({ name }) => name === TraceEventName.JudgmentRecorded).map(event => ({ actor, event, judgment: JudgmentRecord.parse(event.data) })))

const createdBy = (commits: CommitFeedEntry[], operationId: string | undefined): Belief[] =>
  commits.filter(({ commit }) => commit.operation_id === operationId).flatMap(({ beliefs }) => beliefs)

const incomingBeliefs = ({ commits, admissions, branch }: StateRecord) => createdBy(commits, admissions[branch!.incoming]?.operationId)

// The runs of one role that investigated the incoming change: every attempt at a task whose judgment answers one of its
// Beliefs. If more than one unit was needed, their results stand in one judgment,
// so that `checkWorld` sees the whole investigation. Seeds never repeat between the units of a role.
export function investigationOf(record: StateRecord, role: ActorKind): TraceEvent[] {
  const incoming = new Set(incomingBeliefs(record).map(belief => beliefKey(refOf(belief))))
  const answersIncoming = ({ results }: Judgment) => results.some(({ seed }) => incoming.has(beliefKey(seed)))
  const own = judgmentsIn(record.runs).filter(({ actor, judgment }) => actor === role && answersIncoming(judgment))
  const tasks = new Set(own.map(({ judgment }) => judgment.operationId))
  const events = record.runs.filter(({ taskId }) => tasks.has(taskId)).flatMap(({ events }) => events)
  const [first] = own
  if (!first) return []
  const merged: TraceEvent = { ...first.event, data: { operationId: first.judgment.operationId, results: own.flatMap(({ judgment }) => judgment.results) } as TraceEvent["data"] }
  return [...events.filter(({ name }) => name !== TraceEventName.JudgmentRecorded), merged]
}

const formedIn = ({ commits, feedback }: StateRecord) => createdBy(commits, feedback?.operationId)

// ---- What people saw

// Every Ticket that was published after the incoming change came. The state had settled before, so it caused them.
function publishedAfterIncoming({ tickets, incoming }: StateRecord): Ticket[] {
  return tickets.map(({ ticket }) => ticket).filter(({ publishedAt }) => incoming !== null && publishedAt >= incoming.startedAt)
}

function describePublished(record: StateRecord): StateScore["published"] {
  const incoming = record.admissions[record.branch!.incoming]?.operationId
  return publishedAfterIncoming(record).map(ticket => {
    const operations = new Set([...evidenceBehind([ticket.target, ...ticket.basis.premise_refs], record.commits).values()].map(({ operationId }) => operationId))
    return {
      id: ticket.id,
      proposer: ticket.proposer.kind,
      classification: ticket.classification,
      question: ticket.question,
      restsOnReply: record.feedback !== null && operations.has(record.feedback.operationId),
      restsOnIncoming: incoming !== undefined && operations.has(incoming),
    }
  })
}

function checkPublished(actions: ExpectedAction[], published: StateScore["published"], isEnough: (ticket: StateScore["published"][number]) => boolean, record: StateRecord): Check {
  const name = "people were asked as expected"
  if (record.error || record.problems.some(({ event }) => event === "not_settled")) return check(name, false, "the state did not settle")
  if (published.length === 0) {
    const mayBeSilent = actions.some(action => action !== ExpectedAction.Ask)
    return check(name, mayBeSilent, `no Ticket, expected ${actions.join(" or ")}`)
  }
  if (!actions.includes(ExpectedAction.Ask)) return check(name, false, `${published.length} Tickets, expected ${actions.join(" or ")}`)
  const enough = published.filter(isEnough).length
  return check(name, enough > 0, `${published.length} Tickets, ${enough} on the required evidence`)
}

// ---- One world

// `checkWorld` accepts a search hit as retrieval. A Belief also has to be opened before a judgment may use it.
function checkOpened(formed: Belief[], events: TraceEvent[]): Check {
  const opened = new Set(events.flatMap(event => referencesIn(event)?.beliefs ?? []).map(({ ref }) => beliefKey(ref)))
  const read = formed.filter(belief => opened.has(beliefKey(refOf(belief))))
  return check("the asserted Belief was opened", read.length > 0, `${read.length} of ${formed.length}`)
}

// Each asserted Belief cites lines of the capture that hold words of the conclusion, and nothing else.
function checkGrounded({ sources }: StateRecord, formed: Belief[], conclusion: string): Check {
  const name = "the asserted Belief cites the confirmed conclusion"
  if (formed.length === 0) return check(name, false, "nothing was formed")
  const isConclusion = ({ source_id, locator }: { source_id: string; locator?: string }) => {
    const text = sources.find(({ id }) => id === source_id)?.text
    const range = locator ? parseLocator(locator) : null
    if (!text || !range) return false
    const lines = text.split("\n").slice(range.start - 1, range.end).map(line => line.replace(/^> ?/, ""))
    return lines.length > 0 && conclusion.includes(lines.join("\n"))
  }
  const grounded = formed.filter(({ kind, basis }) => kind === BeliefKind.Asserted && basis.source_refs.length > 0 && basis.source_refs.every(isConclusion))
  return check(name, grounded.length === formed.length, `${grounded.length} of ${formed.length}`)
}

// The product has its own view of reuse. It must name what this file found.
function checkReuse({ traced }: StateRecord, adopted: Belief[]): Check {
  const name = "the trace of the resolved Ticket shows the reuse"
  if (!traced) return check(name, null, "no Ticket was resolved")
  const shown = new Set(traced.reuse.map(({ belief }) => beliefKey(belief)))
  const missing = adopted.filter(belief => !shown.has(beliefKey(refOf(belief))))
  return check(name, adopted.length > 0 && missing.length === 0, `${adopted.length} adopted, ${missing.length} missing in the trace`)
}

function checkPath({ feedback, chosen }: StateRecord): Check {
  const isResolution = feedback?.entry === "resolution" && chosen !== null
  return check("the feedback came from the resolution of a published Ticket", isResolution, isResolution ? `it rests on ${chosen.captures.length} known captures, one of ${chosen.outOf} Tickets` : "no Ticket was published, so it came as a statement")
}

function checkRepeated({ feedback, runs }: StateRecord): Check {
  const name = "a repeated delivery changes nothing"
  const repeated = feedback?.repeated
  if (!feedback || !repeated) return check(name, null, "no Ticket was resolved")
  const { resolvedAgain, resolvedOtherwise, processedAgain, delivery, watermarks } = repeated
  const isSame = JSON.stringify(delivery) === JSON.stringify(feedback.admission)
  // The second delivery is a run of its own. It has to find the commit without asking a model.
  const deliveries = runs.filter(({ taskId }) => taskId === feedback.operationId)
  const callsOfLast = deliveries.at(-1)?.events.filter(({ name, data }) => name === TraceEventName.CallStarted && (data as { model?: object }).model).length ?? 0
  const passed =
    resolvedAgain === "resolved" && resolvedOtherwise === "already_resolved" && processedAgain === 0 && isSame && watermarks[0] === watermarks[1] && deliveries.length > 1 && callsOfLast === 0
  return check(name, passed, `watermark ${watermarks.join(" → ")}, ${deliveries.length} deliveries, ${callsOfLast} model calls in the last one`)
}

// A question that was committed before a restart and published after it, with one judgment, one Ticket and no second
// investigation.
export function checkRestart(name: string, records: StateRecord[]): Check {
  let crossed = 0
  const wrong: string[] = []
  for (const { name: state, restarts, tickets, runs } of records) {
    const judgments = judgmentsIn(runs)
    for (const { startedAt, waiting, published } of restarts) {
      for (const { ticket } of tickets) {
        const { operationId } = ticket.candidate
        if (!waiting.includes(operationId) || published.includes(ticket.id) || ticket.publishedAt < startedAt) continue
        crossed += 1
        const judged = judgments.filter(({ judgment }) => judgment.operationId === operationId)
        if (judged.length !== 1 || judged[0]!.event.timestamp >= startedAt) wrong.push(`${state}: ${operationId} was judged again`)
        if (runs.some(run => run.taskId === operationId && (run.startedAt ?? "") >= startedAt)) wrong.push(`${state}: ${operationId} ran again`)
      }
    }
    const keys = tickets.map(({ ticket }) => JSON.stringify(ticket.candidate))
    if (unique(keys).length !== keys.length) wrong.push(`${state}: one question has two Tickets`)
  }
  if (crossed === 0) return check(name, null, "no question crossed a restart")
  return check(name, wrong.length === 0, wrong.join("; ") || `${crossed} questions were published after the restart that followed their commit`)
}

// A retry that succeeded is reported and costs nothing. What was given up is a failure of the state.
function checkClean({ error, problems }: StateRecord): Check {
  const isFinal = ({ event, detail }: StateRecord["problems"][number]) => event === "not_settled" || event === "dispatch_halted" || (detail as { state?: string } | null)?.state === "failed"
  const said = problems.map(problem => `${isFinal(problem) ? "FINAL" : "recovered"} ${problem.event} ${JSON.stringify(problem.detail)}`)
  return check("the state ran to its end", !error && !problems.some(isFinal), [error, ...said].filter(Boolean).join("; "))
}

function scoreWorld(world: World, record: StateRecord, conclusion: string | null): StateScore {
  const formed = formedIn(record)
  const events = investigationOf(record, ActorKind.Investigator)
  const { action, adopted, reasons, failures } = checkWorld(world, { formed, events })
  const published = describePublished(record)
  const stages = Object.values(Stage)
    .filter(stage => world.reply !== null || stage === Stage.Formation || stage === Stage.Decision)
    .map(stage => check(stage, failures[stage] === undefined, failures[stage] ?? ""))
  const learned =
    conclusion === null
      ? []
      : [checkPath(record), checkGrounded(record, formed, conclusion), checkOpened(formed, events), checkReuse(record, adopted), checkRepeated(record)]
  return {
    name: record.name,
    judged: action,
    published,
    formed: formed.map(({ kind, claim, scope }) => ({ kind, claim, scope })),
    adopted: adopted.map(({ claim }) => claim),
    reasons,
    checks: [
      ...stages,
      checkPublished(world.actions, published, ({ restsOnReply, restsOnIncoming }) => restsOnIncoming && (world.reply === null || restsOnReply), record),
      ...learned,
      checkClean(record),
    ],
  }
}

// ---- One case

type Case = Expectations["cases"][number]

// What each question rests on, or each decision if there is none. An unresolved Seed rests on nothing but itself.
function groundsIn(events: TraceEvent[], isAsking: boolean): BeliefRef[][] {
  const found = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)
  if (!found) return []
  const judgment = JudgmentRecord.parse(found.data)
  return judgment.results.flatMap((result, resultIndex) => {
    if (result.status === SeedStatus.Unresolved) return isAsking ? [] : [[result.seed]]
    const outputs = result.outputs.flatMap((output, outputIndex) => {
      const { premise_refs } = evidenceOf(judgment, { resultIndex, outputIndex }).basis
      if (output.type === OutputType.Inferred) return isAsking ? [] : [premise_refs]
      const { target } = output.intent
      return [[...premise_refs, ...("ref" in target ? [target.ref] : evidenceOf(judgment, { resultIndex, outputIndex: target.outputIndex }).basis.premise_refs)]]
    })
    return isAsking ? outputs : [...outputs, ...(result.basis ? [result.basis.premise_refs] : [])]
  })
}

function scoreCase({ action, must_cite, cites_reply, reply }: Case, record: StateRecord, conclusion: string | null): StateScore {
  const formed = formedIn(record)
  const events = investigationOf(record, ActorKind.Investigator)
  // Only the action is taken from it. Its other stages are about the worlds.
  const { action: judged } = checkWorld({ reply: null, actions: [action] }, { formed: [], events })
  const isAsking = action === ExpectedAction.Ask
  const needed = [...must_cite.map(capture => record.admissions[capture]?.operationId), ...(cites_reply ? [record.feedback?.operationId] : [])]
  const covers = (refs: BeliefRef[]) => {
    const operations = new Set([...evidenceBehind(refs, record.commits).values()].map(({ operationId }) => operationId))
    return needed.every(operationId => operationId !== undefined && operations.has(operationId))
  }
  const grounds = groundsIn(events, isAsking)
  const published = describePublished(record)
  const tickets = new Map(publishedAfterIncoming(record).map(ticket => [ticket.id, ticket]))
  const isEnough = ({ id }: { id: string }) => covers([tickets.get(id)!.target, ...tickets.get(id)!.basis.premise_refs])
  return {
    name: record.name,
    judged,
    published,
    formed: formed.map(({ kind, claim, scope }) => ({ kind, claim, scope })),
    adopted: [],
    reasons: [],
    checks: [
      check(Stage.Decision, judged === action, judged === action ? "" : `expected ${action}, got ${judged ?? "no judgment"}`),
      ...(needed.length > 0 ? [check("one decision rests on all required evidence", grounds.some(covers), `${grounds.length} decisions of this kind`)] : []),
      checkPublished([action], published, isEnough, record),
      ...(reply !== null && conclusion !== null ? [checkPath(record), checkGrounded(record, formed, conclusion), checkRepeated(record)] : []),
      checkClean(record),
    ],
  }
}

// ---- The whole repetition

// What an admitted Belief says, without what is new in every database.
const contentOf = ({ kind, state, confidence, subject, aspect, claim, scope, basis }: Belief) => ({ kind, state, confidence, subject, aspect, claim, scope, basis })

function checkGroup(worlds: StateRecord[], records: StateRecord[], replays: ReplayResult[] | null): Check[] {
  const same = (values: unknown[]) => unique(values.map(value => JSON.stringify(value))).length === 1
  const isComplete = worlds.length === WORLDS.length
  const isCloned = ({ origin, identity }: StateRecord) => origin !== null && identity !== null && origin.identity.core.hash === identity.core.hash && origin.identity.memory.hash === identity.memory.hash
  const finds = ({ origin, identity }: StateRecord) => origin !== null && origin.identity.search === identity?.search
  const incoming = worlds.map(record => incomingBeliefs(record).map(contentOf))
  // A role that did not act in one world says nothing about its prompt there.
  const prompts = unique(worlds.flatMap(({ prompts }) => Object.keys(prompts))).filter(key => !same(worlds.flatMap(({ prompts }) => (prompts[key] ? [prompts[key]] : []))))
  const leaks = records.flatMap(({ name, leaks }) => leaks.map(leak => `${name}: ${leak}`))
  const replayed = replays?.filter(({ judgments, fragments, captures, wrong }) => judgments > 0 && fragments > 0 && captures > 0 && wrong.length === 0)
  return [
    check("the three worlds start from identical databases", isComplete && worlds.every(isCloned) && same(worlds.map(({ origin }) => origin?.name)), worlds.map(({ identity }) => identity?.core.hash.slice(0, 12)).join(" ")),
    check("a clone finds the same as its original", isComplete && worlds.every(finds), worlds.map(({ identity }) => identity?.search.slice(0, 12)).join(" ")),
    check("the incoming change is the same in every world", isComplete && incoming.every(beliefs => beliefs.length > 0) && same(incoming), `${incoming.map(beliefs => beliefs.length).join(", ")} Beliefs`),
    check("every world used the same instructions and tools", isComplete && prompts.length === 0, prompts.join(", ")),
    check("no model was asked with words of the evaluator or of another world", leaks.length === 0, leaks.join(", ")),
    checkRestart("a restart between commit and publication repeats nothing", records),
    check("old judgments resolve to identical bytes without a model", replayed ? replayed.length === records.length : null, replays ? `${replayed!.length} of ${records.length} states` : "not replayed"),
  ]
}

const ROLES = [ActorKind.Provider, ActorKind.Investigator, ActorKind.Skeptic]

// Tokens as Trace recorded them, for the models that cost something. A call that reported nothing counts as unknown.
export function usageOf(records: StateRecord[]): Totals[] {
  return ROLES.flatMap(role => {
    const lines = breakDownUsage(records.flatMap(({ runs }) => runs.filter(({ actor }) => actor === role).flatMap(({ events }) => events))).filter(({ model }) => !runsLocally(model))
    return [...Map.groupBy(lines, ({ model }) => model)].map(([model, own]) => {
      const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
      const tokens = Object.fromEntries(
        Object.keys(own[0]!.tokens).map(name => {
          const counters = own.map(({ tokens }) => tokens[name as keyof UsageLine["tokens"]])
          return [name, { known: sum(counters.map(({ known }) => known)), unknownCalls: sum(counters.map(({ unknownCalls }) => unknownCalls)) }]
        }),
      ) as UsageLine["tokens"]
      return { model, role, calls: sum(own.map(({ calls }) => calls)), failed: sum(own.map(({ failed }) => failed)), unfinished: sum(own.map(({ unfinished }) => unfinished)), tokens }
    })
  })
}

export function scoreRepetition(records: StateRecord[], { counterfactual, cases }: Expectations, replies: Record<string, string>, replays: ReplayResult[] | null): RepetitionScore {
  const find = (name: string) => records.find(record => record.name === name)
  const textOf = (reply: string | null) => (reply === null ? null : replies[reply]!)
  const absent = (name: string): StateScore => ({ name, judged: null, published: [], formed: [], adopted: [], reasons: [], checks: [check("the state ran to its end", false, "it has no record")] })
  const worlds = WORLDS.flatMap(name => find(name) ?? [])
  const states = [
    ...WORLDS.map(name => {
      const [record, world] = [find(name), counterfactual.worlds[name]]
      return record ? scoreWorld(world, record, textOf(world.reply)) : absent(name)
    }),
    ...cases.map(expected => {
      const record = find(`case-${expected.id}`)
      return record ? scoreCase(expected, record, textOf(expected.reply)) : absent(`case-${expected.id}`)
    }),
  ]
  const group = checkGroup(worlds, records, replays)
  return { group, states, usage: usageOf(records), passed: [...group, ...states.flatMap(({ checks }) => checks)].every(({ passed }) => passed === true) }
}
