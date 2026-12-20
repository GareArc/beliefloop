// Evaluator only. Nothing that feeds a model may import this file.
import { readFile } from "node:fs/promises"
import { z } from "zod"
import {
  type Belief,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  evidenceOf,
  Id,
  type Judgment,
  JudgmentRecord,
  OutputType,
  referencesIn,
  SeedStatus,
  type TraceEvent,
  TraceEventName,
  type ValueOf,
} from "../contracts"

export const ExpectedAction = { Ask: "ask", NoQuestion: "no_question", Unknown: "unknown" } as const
export type ExpectedAction = ValueOf<typeof ExpectedAction>

const criteria = z.array(z.string().regex(/^C\d+$/)).min(1)

const World = z.strictObject({ reply: Id.nullable(), actions: z.array(z.enum(ExpectedAction)).min(1) })
export type World = z.infer<typeof World>

// The captures are named once for all three worlds, so that only the reply can differ.
export const Counterfactual = z
  .strictObject({
    criteria,
    known: z.array(Id),
    incoming: Id,
    worlds: z.strictObject({ control: World, a: World, b: World }),
  })
  .refine(
    ({ worlds: { control, a, b } }) => control.reply === null && a.reply !== null && b.reply !== null && a.reply !== b.reply,
    { path: ["worlds"], error: "needs a control without a reply and two different replies" },
  )

const Expectations = z.strictObject({
  counterfactual: Counterfactual,
  cases: z.array(
    z.strictObject({
      id: Id,
      criteria,
      known: z.array(Id),
      incoming: Id,
      reply: Id.nullable(),
      action: z.enum(ExpectedAction),
      must_cite: z.array(Id),
      cites_reply: z.boolean(),
    }),
  ),
})
export type Expectations = z.infer<typeof Expectations>

export async function loadExpectations(scenario: string): Promise<Expectations> {
  return Expectations.parse(
    JSON.parse(await readFile(new URL(`./${scenario}/expectations.json`, import.meta.url), "utf8")),
  )
}

export const Stage = {
  Formation: "formation",
  Retrieval: "retrieval",
  Adoption: "adoption",
  Decision: "decision",
} as const
export type Stage = ValueOf<typeof Stage>

// `formed` is what the admitted reply became, read back from the Belief Space. `events` is the trace of the run that
// investigated the incoming capture.
export type WorldRun = { formed: Belief[]; events: TraceEvent[] }

export type WorldReport = {
  action: ExpectedAction | null
  // Structure cannot show that the right statement was used in the right scope. A person compares these with the reply.
  adopted: Belief[]
  // One reason per stage that failed.
  failures: Partial<Record<Stage, string>>
}

// Follows the reply through the recorded run: did it become Beliefs, did a read return one of them, did an output adopt
// that exact revision, and does the decision match and rest on both the reply and the incoming change? The state of a
// Review is never consulted.
export function checkWorld({ reply, actions }: World, { formed, events }: WorldRun): WorldReport {
  const recorded = events.find(event => event.name === TraceEventName.JudgmentRecorded)
  const judgment = recorded ? JudgmentRecord.parse(recorded.data) : null
  const action = judgment && actionOf(judgment)
  const outputs = judgment ? outputsWithPremises(judgment) : []
  const citedIn = (refs: BeliefRef[]) => {
    const keys = new Set(refs.map(beliefKey))
    return ({ id, revision }: Belief) => keys.has(beliefKey({ belief_id: id, revision }))
  }
  const retrieved = events.flatMap(event => {
    const returned = referencesIn(event)
    return returned ? [...returned.candidates, ...returned.beliefs] : []
  })
  const adopted = formed.filter(citedIn(outputs.flatMap(({ premises }) => premises)))
  const grounded = outputs.some(
    ({ type, seed, premises }) =>
      (action !== ExpectedAction.Ask || type === OutputType.Review) &&
      premises.some(ref => beliefKey(ref) === beliefKey(seed)) &&
      (reply === null || formed.some(citedIn(premises))),
  )

  const failures: WorldReport["failures"] = {}
  if (reply === null && formed.length > 0) failures.formation = "the control must have no reply"
  if (reply !== null) {
    if (formed.length === 0 || formed.some(({ kind }) => kind !== BeliefKind.Asserted)) {
      failures.formation = "the reply did not become Asserted Beliefs"
    }
    if (!formed.some(citedIn(retrieved))) failures.retrieval = "no recorded read returned a Belief from the reply"
    if (adopted.length === 0) failures.adoption = "no output rests on a Belief from the reply"
  }
  if (!action) failures.decision = "the run recorded no judgment"
  else if (!actions.includes(action)) failures.decision = `expected ${actions.join(" or ")}, got ${action}`
  else if (!grounded && (reply !== null || action === ExpectedAction.Ask)) {
    failures.decision = `the decision does not rest on the incoming change${reply === null ? "" : " and the reply"}`
  }
  return { action, adopted, failures }
}

function actionOf({ results }: Judgment): ExpectedAction {
  if (results.some(({ outputs }) => outputs.some(({ type }) => type === OutputType.Review))) return ExpectedAction.Ask
  const unresolved = results.some(({ status }) => status === SeedStatus.Unresolved)
  return unresolved ? ExpectedAction.Unknown : ExpectedAction.NoQuestion
}

// A question also rests on the Belief or the inference that it is about.
function outputsWithPremises(judgment: Judgment) {
  return judgment.results.flatMap(({ seed, outputs }, resultIndex) => {
    const premisesOf = (outputIndex: number) => evidenceOf(judgment, { resultIndex, outputIndex }).basis.premise_refs
    return outputs.map((output, outputIndex) => {
      const premises = [...premisesOf(outputIndex)]
      if (output.type === OutputType.Review) {
        const { target } = output.intent
        premises.push(...("ref" in target ? [target.ref] : premisesOf(target.outputIndex)))
      }
      return { type: output.type, seed, premises }
    })
  })
}
