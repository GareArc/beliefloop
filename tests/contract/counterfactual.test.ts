import { describe, expect, test } from "bun:test"
import { checkWorld, loadExpectations, Stage, type WorldReport } from "../../evals/expectations"
import { loadInputs } from "../../evals/scenario"
import {
  ActorKind,
  AdmissionStatus,
  type Basis,
  type Belief,
  BeliefKind,
  type BeliefRef,
  type Judgment,
  type JudgmentOutput,
  type ModelMessage,
  OperationErrorCode,
  ReadStatus,
  type SeedResult,
  SeedStatus,
  type TraceRecorder,
  type TraceRef,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution } from "../doubles/execution"
import { RecordingReviewDesk, ScriptedIntake } from "../doubles/interaction"
import { ScriptedModel } from "../doubles/model"
import { admit, dispatch, simulatedAssertions } from "./consumers"
import { as, draft } from "./examples"

// SIMULATED. No model runs here. A fixed rule stands in for one, so this proves that the evaluator follows a reply
// through admission, retrieval, adoption and decision. It is no evidence that BeliefLoop learns.
const SCENARIO = "publishing-defaults"
const { captures, replies } = await loadInputs(SCENARIO)
const { counterfactual } = await loadExpectations(SCENARIO)
const { known, incoming, worlds } = counterfactual

type Answer = { outputs: JudgmentOutput[]; basis?: Basis }
type Rule = (seed: Belief, evidence: Belief[]) => Answer
const refOf = ({ id, revision }: Belief): BeliefRef => ({ belief_id: id, revision })
const visibility = ({ claim }: Belief) => /\b(public|restricted)\b/.exec(claim)?.[1]
const basisOn = (...beliefs: Belief[]) => ({ source_refs: [], premise_refs: beliefs.map(refOf), reason: "Compared the two defaults" })

const noFinding = (...beliefs: Belief[]): Answer => ({ outputs: [], basis: basisOn(...beliefs) })
const agree = (seed: Belief, statement: Belief): JudgmentOutput => ({
  type: "inferred",
  draft: draft({ kind: "inferred", claim: "It follows the stated default", basis: basisOn(seed, statement) }),
  reads: [],
})
const ask = (seed: Belief, other: Belief): JudgmentOutput => ({
  type: "review",
  classification: "open_question",
  intent: { target: { ref: refOf(seed) }, question: "Is this default intended?", reason: "It differs", delivery: "notify" },
  basis: basisOn(seed, other),
  reads: [],
})
const enterprise = (evidence: Belief[]) =>
  evidence.find(({ kind, subject }) => kind === "asserted" && subject.startsWith("Enterprise"))

// Follows a retrieved statement about the edition. Without one, it asks why the two editions differ.
const followStatement: Rule = (seed, evidence) => {
  const statement = enterprise(evidence)
  const other = evidence.find(({ kind, subject }) => kind === "observed" && subject.startsWith("Community"))!
  if (statement && visibility(statement) === visibility(seed)) return noFinding(seed, statement)
  return { outputs: [ask(seed, statement ?? other)] }
}

type Rebind = (reads: TraceRef[]) => TraceRef[]
type Setup = { rule?: Rule; reply?: string | null; indexMissesReply?: boolean; rebind?: Rebind }

// Imitates a role that binds its decision to the wrong reads.
function rebinding(recorder: TraceRecorder, rebind: Rebind): TraceRecorder {
  const rebound = (result: SeedResult): SeedResult =>
    result.status === SeedStatus.Covered ? { ...result, reads: rebind(result.reads ?? []) } : result
  return {
    ...recorder,
    recordJudgment: (unit, { results }) => recorder.recordJudgment(unit, { results: results.map(rebound) }),
  }
}

// One isolated state. Everything except the reply is the same for every world.
async function runWorld(reply: string | null, setup: Setup = {}) {
  const { rule = followStatement, indexMissesReply = false, rebind } = setup
  const core = new SimulatedCore()
  const trace = new SimulatedTrace()
  const reads = new SimulatedRead(core)
  const admitting = (taskId: string) => simulatedExecution({ taskId, ...as(ActorKind.Provider), trace })
  const capture = (id: string) => captures.find(({ source }) => source.id === id)!
  for (const id of known) await admit(core, capture(id), admitting(`admit-${id}`))
  const start = await core.snapshot()

  let formed: Belief[] = []
  if (reply !== null) {
    const author = { kind: ActorKind.Human, id: "ana" }
    const signal = { submissionId: "reply-1", author, turns: [{ speaker: author, text: reply }] }
    const admission = await new ScriptedIntake(core, simulatedAssertions).submit(signal, admitting("reply-1"))
    if (admission.status === AdmissionStatus.Admitted) {
      const found = await Promise.all(admission.commit.changes.map(({ after }) => core.get(after)))
      formed = found.flatMap(read => (read.status === ReadStatus.Ok ? [read.value.belief] : []))
    }
  }
  if (indexMissesReply) reads.holdAt(start.watermark)

  const event = (await admit(core, capture(incoming), admitting(`admit-${incoming}`)))!
  const seed = event.changes[0]!.after
  const context = simulatedExecution({
    taskId: "investigate-1",
    causes: [event.operation_id],
    ...as(ActorKind.Investigator),
    trace,
  })
  const answer = ([message]: ModelMessage[]): Judgment => {
    const evidence: Belief[] = JSON.parse(String(message!.content))
    const about = evidence.find(({ id }) => id === seed.belief_id)!
    const { outputs, basis } = rule(about, evidence)
    return { results: [{ seed, status: SeedStatus.Covered, outputs, ...(basis && { basis, reads: [] }) }] }
  }
  const model = new ScriptedModel([{ output: answer }])
  const ports = { reads, monitor: reads, model, lifecycle: core, trace, desk: new RecordingReviewDesk() }
  const unit = { seeds: [seed], minWatermark: event.watermark }
  const running = dispatch(ports, unit, rebind ? { ...context, trace: rebinding(context.trace, rebind) } : context)
  if (rebind) await expect(running).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  else await running
  const found = await core.get(seed)
  return {
    start,
    heads: (await core.snapshot()).heads,
    seeded: found.status === ReadStatus.Ok && found.value.belief,
    run: { formed, events: trace.eventsOf(context.runId) },
  }
}

const textOf = (reply: string | null) => (reply === null ? null : replies[reply]!)
const failedStages = ({ failures }: WorldReport) => Object.keys(failures)

describe("the counterfactual group, simulated", () => {
  test("only the reply differs, and each world decides by what it read and adopted", async () => {
    const runs = await Promise.all(
      Object.values(worlds).map(async world => ({ world, ...(await runWorld(textOf(world.reply))) })),
    )
    expect(new Set(runs.map(({ start }) => JSON.stringify(start))).size).toBe(1)
    const incomingClaims = runs.map(({ seeded }) => seeded && [seeded.claim, seeded.scope, seeded.basis])
    expect(new Set(incomingClaims.map(claim => JSON.stringify(claim))).size).toBe(1)

    const reports = runs.map(({ world, run }) => checkWorld(world, run))
    expect(reports.map(({ action }) => action)).toEqual(["ask", "no_question", "ask"])
    expect(reports.map(failedStages)).toEqual([[], [], []])
    expect(reports.map(({ adopted }) => adopted.map(({ claim }) => claim))).toEqual([
      [],
      ["Regular publications are restricted by default"],
      ["Regular publications are public by default"],
    ])
    expect(reports.map(({ reasons }) => reasons)).toEqual(Array(3).fill(["Compared the two defaults"]))

    const created = runs.map(({ heads }) => heads.filter(({ kind }) => kind === BeliefKind.Inferred))
    expect(created).toEqual([[], [], []])
  })

  const silent: Rule = () => ({ outputs: [] })
  const ignoreStatement: Rule = (seed, evidence) => followStatement(seed, evidence.filter(({ kind }) => kind !== "asserted"))
  const infer: Rule = (seed, evidence) => ({ outputs: [agree(seed, enterprise(evidence)!)] })
  const askElsewhere: Rule = (seed, evidence) => ({
    outputs: [...infer(seed, evidence).outputs, ...ignoreStatement(seed, evidence).outputs],
  })
  test.each<[string, "a" | "b", Setup, Stage[]]>([
    ["the reply made no claim", "b", { reply: "Not sure." }, [Stage.Formation, Stage.Retrieval, Stage.Adoption, Stage.Decision]],
    ["the index never returned the reply", "b", { indexMissesReply: true }, [Stage.Retrieval, Stage.Adoption, Stage.Decision]],
    ["the reply was read but not adopted", "b", { rule: ignoreStatement }, [Stage.Adoption, Stage.Decision]],
    ["the run stayed silent, which shows no adoption", "a", { rule: silent }, [Stage.Adoption, Stage.Decision]],
    ["the decision cites only the incoming change", "a", { rule: seed => noFinding(seed) }, [Stage.Adoption, Stage.Decision]],
    ["the decision cites only the reply", "a", { rule: (_, read) => noFinding(enterprise(read)!) }, [Stage.Decision]],
    ["the inference ignores the incoming change", "a", { rule: (_, read) => infer(enterprise(read)!, read) }, [Stage.Decision]],
    ["the decision names no read", "a", { rebind: () => [] }, [Stage.Adoption, Stage.Decision]],
    ["the decision names only the search", "a", { rebind: reads => reads.slice(1, 2) }, [Stage.Adoption, Stage.Decision]],
    ["the reply was adopted but not followed", "b", { rule: infer }, [Stage.Decision]],
    ["the run found nothing in spite of the reply", "b", { rule: (seed, read) => noFinding(seed, enterprise(read)!) }, [Stage.Decision]],
    ["the question rests on something else", "b", { rule: askElsewhere }, [Stage.Decision]],
    ["the run got the other reply", "a", { reply: replies[worlds.b.reply!]! }, [Stage.Decision]],
  ])("fails when %s", async (_, name, setup, stages) => {
    const world = worlds[name]
    const { run } = await runWorld(setup.reply ?? textOf(world.reply), setup)
    expect(failedStages(checkWorld(world, run))).toEqual(stages)
  })

  test("accepts an inference that rests on the reply instead of a decision without outputs", async () => {
    const { run } = await runWorld(textOf(worlds.a.reply), { rule: infer })
    expect(checkWorld(worlds.a, run)).toMatchObject({ action: "no_question", reasons: ["Compared the two defaults"], failures: {} })
  })

  test("accepts a question about an inference that rests on the reply, even if it cites less itself", async () => {
    const indirect: Rule = (seed, evidence) => {
      const about = ask(seed, seed)
      if (about.type !== "review") throw new Error("Expected a question")
      const question = { ...about, intent: { ...about.intent, target: { outputIndex: 0 } } }
      return { outputs: [agree(seed, enterprise(evidence)!), question] }
    }
    const { run } = await runWorld(textOf(worlds.b.reply), { rule: indirect })
    expect(failedStages(checkWorld(worlds.b, run))).toEqual([])
  })

  test("records any decision of the control, but a question must rest on the incoming change", async () => {
    const { run } = await runWorld(null, { rule: silent })
    expect(checkWorld(worlds.control, run)).toEqual({ action: "no_question", adopted: [], reasons: [], failures: {} })
    const elsewhere: Rule = (_, evidence) => {
      const other = evidence.find(({ subject }) => subject.startsWith("Community"))!
      return { outputs: [ask(other, other)] }
    }
    const unfounded = await runWorld(null, { rule: elsewhere })
    expect(failedStages(checkWorld(worlds.control, unfounded.run))).toEqual([Stage.Decision])
  })

  test("fails a control that has a reply, a reply that became something else, and a run without a judgment", async () => {
    const { run } = await runWorld(textOf(worlds.a.reply))
    expect(failedStages(checkWorld(worlds.control, run))).toEqual([Stage.Formation])
    const inferred = run.formed.map(belief => ({ ...belief, kind: BeliefKind.Inferred }))
    expect(failedStages(checkWorld(worlds.a, { ...run, formed: inferred }))).toEqual([Stage.Formation])
    expect(failedStages(checkWorld(worlds.control, { formed: [], events: [] }))).toEqual([Stage.Decision])
  })
})
