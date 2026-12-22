// Evaluator only. Compares all repeats of two scenarios that differ in one capture. It keeps apart whether the decision
// changed, whether the evidence was used in a grounded decision, whether it was applied within its scope, and what all of
// that proves. An unchanged decision alone proves nothing about the evidence.
import type { ValueOf } from "../contracts"
import { type ExpectationScore, Expected, type Pair, Trial } from "../evals/investigator/evaluation"

// `planned` is null for runs that did not record their plan. Then nobody knows how many were lost.
export type Trials = { planned: number | null; recorded: number; judged: number; asked: number; right: number; wrong: number; unresolved: number; reader: number }

// How the evidence relates to the change. `Applies` and `Outside` are the two reasons why a decision must stay the same.
export const Relation = { Decides: "decides the question", Applies: "applies, and the question stays", Outside: "is about something else" } as const
export type Relation = ValueOf<typeof Relation>

// `Failed`: with the evidence at hand, the decision was wrong or the evidence was applied outside its scope. `Unproven`:
// nothing speaks against its use and nothing shows it. Only the first one is a fault.
export const Influence = {
  Demonstrated: "demonstrated",
  Partly: "partly demonstrated",
  Reader: "needs a reader",
  Unproven: "insufficient evidence",
  Failed: "failed",
  NotRun: "not run",
} as const
export type Influence = ValueOf<typeof Influence>

export type PairScore = {
  pair: Pair
  relation: Relation
  with: Trials
  without: Trials
  // Of the asking alone. "same" says nothing about the reason.
  stability: "same" | "differs" | "varies" | "unknown"
  // Trials whose right decision adopts the evidence. A question must adopt all other required evidence too.
  used: number
  // Trials in which the evidence silenced a question that it is not about.
  misapplied: number
  influence: Influence
  why: string
}
type Planned = { with: number | null; without: number | null }

export function scorePair(pair: Pair, withRuns: ExpectationScore[], withoutRuns: ExpectationScore[], planned: Planned = { with: null, without: null }): PairScore {
  const a = trialsOf(withRuns, planned.with)
  const b = trialsOf(withoutRuns, planned.without)
  const judged = withRuns.filter(({ decided }) => decided)
  const adopts = ({ adopted }: ExpectationScore) => adopted.includes(pair.evidence)
  const used = judged.filter(score => score.trial === Trial.Right && adopts(score) && (score.expected !== Expected.Ask || score.grounded)).length
  const misapplied = judged.filter(score => score.misapplied && !score.asked).length
  const need = withRuns[0]?.evidence.find(({ id }) => id === pair.evidence)?.need
  const relation = pair.expect === "changes" ? Relation.Decides : need === "required" ? Relation.Applies : Relation.Outside
  const [rateA, rateB] = [a.asked / a.judged, b.asked / b.judged]
  const isComparable = a.judged > 0 && b.judged > 0
  const isUniform = [rateA, rateB].every(rate => rate === 0 || rate === 1)
  const stability = !isComparable ? "unknown" : !isUniform ? "varies" : rateA === rateB ? "same" : "differs"
  const lost = [a, b].reduce((sum, { planned, recorded, judged }) => sum + (planned ?? recorded) - judged, 0)

  const [influence, why] = decide()
  return { pair, relation, with: a, without: b, stability, used, misapplied, influence, why: lost > 0 ? `${why}. ${lost} trials gave no judgment` : why }

  function decide(): [Influence, string] {
    if (!isComparable) {
      const isPlanned = [a, b].every(({ planned, recorded }) => (planned ?? recorded) > 0)
      return isPlanned ? [Influence.Unproven, "one side has no judgment to compare"] : [Influence.NotRun, "one side was not run"]
    }
    if (misapplied > 0) return [Influence.Failed, `applied outside its scope in ${misapplied}/${a.judged}`]
    if (relation === Relation.Outside) return decideOutside()
    const isAlwaysUsed = used === a.judged && lost === 0
    if (relation === Relation.Applies) {
      if (isAlwaysUsed) return [Influence.Demonstrated, "every question rests on it. That shows use in the grounds, not a changed decision"]
      if (used > 0) return [Influence.Partly, `${used}/${a.judged} questions rest on it`]
    } else {
      const isShifted = withRuns[0]!.expected === Expected.Ask ? rateA > rateB : rateA < rateB
      if (isAlwaysUsed && b.right === b.judged) return [Influence.Demonstrated, "every decision is another one with it and rests on it"]
      if (used > 0 && isShifted) return [Influence.Partly, `${used}/${a.judged} decide as expected and rest on it, and ${b.right}/${b.judged} decide as expected without it`]
      if (used > 0) return [Influence.Unproven, `${used}/${a.judged} rest on it, but the decision is no different without it`]
    }
    if (a.wrong > 0) return [Influence.Failed, `${a.wrong}/${a.judged} decide otherwise than expected although the Belief Space held it, and none shows its use`]
    if (a.right > 0) return [Influence.Unproven, "the decision is as expected but does not rest on it"]
    return [Influence.Unproven, "no trial reached a decision"]
  }

  function decideOutside(): [Influence, string] {
    if (a.wrong > 0) return [Influence.Failed, `${a.wrong}/${a.judged} lack the question that must stay`]
    const named = judged.filter(score => adopts(score) || score.misapplied).length
    if (named > 0) return [Influence.Reader, `${named}/${a.judged} name it beside the question. A person must confirm that it is a contrast and not a permission`]
    const opened = judged.filter(({ evidence }) => evidence.some(({ id, stages }) => id === pair.evidence && stages.opened)).length
    return [Influence.Unproven, `no decision mentions it, so nothing shows that its scope was considered. It was opened in ${opened}/${a.judged}`]
  }
}

function trialsOf(runs: ExpectationScore[], planned: number | null): Trials {
  const count = (wanted: Trial) => runs.filter(({ trial }) => trial === wanted).length
  return {
    planned,
    recorded: runs.length,
    judged: runs.filter(({ decided }) => decided).length,
    asked: runs.filter(({ decided, asked }) => decided && asked).length,
    right: count(Trial.Right),
    wrong: count(Trial.Wrong),
    unresolved: count(Trial.Unresolved),
    reader: count(Trial.Reader),
  }
}
