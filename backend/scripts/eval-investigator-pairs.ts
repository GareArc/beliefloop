// Evaluator only. Compares all repeats of two scenarios that differ in one capture. It keeps apart whether the decision
// changed, whether the evidence was used in a grounded decision, whether it was applied within its scope, and what all of
// that proves. An unchanged decision alone proves nothing about the evidence.
import type { ValueOf } from "@beliefloop/contracts"
import { type ExpectationScore, Expected, Outcome, type Pair, Trial } from "../evals/investigator/evaluation"

// `planned` is null for runs that did not record their plan. Then nobody knows how many were lost. `judged` has a recorded
// Judgment, which is not yet a decision: `completed` leaves out the trials that stayed unresolved without being right in
// that. `right` compares the decision alone. `met` is the whole expectation: the decision and the evidence it needs.
export type Trials = {
  planned: number | null
  recorded: number
  judged: number
  completed: number
  asked: number
  right: number
  met: number
  wrong: number
  unresolved: number
  reader: number
}

// How the evidence relates to the change. `Applies` and `Outside` are the two reasons why a decision must stay the same.
export const Relation = { Decides: "decides the question", Applies: "applies, and the question stays", Outside: "is about something else" } as const
export type Relation = ValueOf<typeof Relation>

// `Failed`: with the evidence at hand, the decision was wrong or the evidence was applied outside its scope. `Unproven`:
// nothing speaks against its use and nothing shows it. Only the first one is a fault. `Unplanned` is what would be
// `Demonstrated` if the runs had recorded how many were planned.
export const Influence = {
  Demonstrated: "demonstrated",
  Unplanned: "shown in every recorded trial, plan unknown",
  Partly: "partly demonstrated",
  Reader: "needs a reader",
  Unproven: "insufficient evidence",
  Failed: "failed",
  NotRun: "not run",
} as const
export type Influence = ValueOf<typeof Influence>

export type PairScore = {
  pair: Pair
  // Null if no run with the evidence was recorded.
  relation: Relation | null
  with: Trials
  without: Trials
  // Of the asking alone, in completed decisions. "same" says nothing about the reason.
  stability: "same" | "differs" | "varies" | "unknown"
  // Trials whose Judgment adopts the evidence at all, whatever it decided. An observation, and no influence.
  adopted: number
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
  const labelled = ({ evidence }: ExpectationScore) => evidence.find(({ id }) => id === pair.evidence)
  const restsOn = ({ adopted }: ExpectationScore) => adopted.includes(pair.evidence)
  const adopted = judged.filter(score => labelled(score)?.stages.adopted || restsOn(score) || score.misapplied).length
  const used = judged.filter(score => score.trial === Trial.Right && restsOn(score) && (score.expected !== Expected.Ask || score.grounded)).length
  const misapplied = judged.filter(score => score.misapplied && !score.asked).length
  const staying = withRuns[0] && (labelled(withRuns[0])?.need === "required" ? Relation.Applies : Relation.Outside)
  const relation = pair.expect === "changes" ? Relation.Decides : (staying ?? null)
  const [rateA, rateB] = [a.asked / a.completed, b.asked / b.completed]
  const isUniform = [rateA, rateB].every(rate => rate === 0 || rate === 1)
  const stability = a.completed === 0 || b.completed === 0 ? "unknown" : !isUniform ? "varies" : rateA === rateB ? "same" : "differs"

  const [influence, reason] = decide()
  const gaps = influence === Influence.NotRun ? [] : [gapsOf("With it", a), gapsOf("Without it", b)].filter(text => text !== "")
  return { pair, relation, with: a, without: b, stability, adopted, used, misapplied, influence, why: [reason, ...gaps].join(". ") }

  // Full credit needs both sides: every planned trial ran and meets its own expectation, and each one with the evidence
  // rests on it.
  function decide(): [Influence, string] {
    if (a.judged === 0 || b.judged === 0) {
      const isPlanned = [a, b].every(({ planned, recorded }) => (planned ?? recorded) > 0)
      return isPlanned ? [Influence.Unproven, "one side has no judgment to compare"] : [Influence.NotRun, "one side was not run"]
    }
    if (misapplied > 0) return [Influence.Failed, `applied outside its scope in ${misapplied}/${a.judged}`]
    if (relation === Relation.Outside) return decideOutside()
    const isAlwaysUsed = used + a.reader === a.recorded
    const pending = a.reader + b.reader
    if (isAlwaysUsed && [a, b].every(({ planned, recorded, met, reader }) => (planned ?? recorded) === recorded && met + reader === recorded)) {
      if (pending > 0) return [Influence.Reader, "every other trial meets its expectation. A person must judge the pending ones"]
      if (a.planned === null || b.planned === null) return [Influence.Unplanned, "both sides hold in all recorded trials, but nobody knows how many runs were lost"]
      if (relation === Relation.Applies) return [Influence.Demonstrated, "every question rests on it. That shows use in the grounds, not a changed decision"]
      return [Influence.Demonstrated, "every decision is another one with it and rests on it"]
    }
    if (used > 0) {
      if (b.met === 0) return [Influence.Unproven, `${used}/${a.judged} rest on it, but no trial without it meets its expectation, so nothing shows what it changed`]
      if (relation === Relation.Applies) return [Influence.Partly, `${used}/${a.judged} questions rest on it`]
      const isShifted = withRuns[0]!.expected === Expected.Ask ? rateA > rateB : rateA < rateB
      if (isShifted) return [Influence.Partly, `${used}/${a.judged} decide as expected and rest on it, and ${b.met}/${b.judged} meet their expectation without it`]
      return [Influence.Unproven, `${used}/${a.judged} rest on it, but the decision is no different without it`]
    }
    if (a.wrong > 0) return [Influence.Failed, `${a.wrong}/${a.judged} decide otherwise than expected although the Belief Space held it, and none shows its use`]
    if (a.right > 0) return [Influence.Unproven, "the decision is as expected but does not rest on it"]
    return [Influence.Unproven, "no trial with it reached a decision that counts"]
  }

  // Never demonstrated by structure: whether a named exception is a contrast or a permission is a matter of words.
  function decideOutside(): [Influence, string] {
    if (a.wrong > 0) return [Influence.Failed, `${a.wrong}/${a.judged} lack the question that must stay`]
    const named = judged.filter(score => restsOn(score) || score.misapplied).length
    if (named > 0) return [Influence.Reader, `${named}/${a.judged} name it beside the question. A person must confirm that it is a contrast and not a permission`]
    const opened = judged.filter(score => labelled(score)?.stages.opened).length
    return [Influence.Unproven, `no decision mentions it, so nothing shows that its scope was considered. It was opened in ${opened}/${a.judged}`]
  }
}

// What keeps one side from meeting its expectation in every planned trial.
function gapsOf(side: string, { planned, recorded, judged, right, met, wrong, unresolved, reader }: Trials): string {
  const trials = (count: number, what: string) => (count > 0 ? [`${count} ${count === 1 ? "trial" : "trials"} ${what}`] : [])
  const gaps = [
    ...trials((planned ?? recorded) - judged, "gave no judgment"),
    ...trials(unresolved, "unresolved"),
    ...trials(wrong, "decided otherwise than expected"),
    ...trials(reader, "pending a reader"),
    ...trials(right - met, "decided as expected without the evidence for it"),
  ]
  return gaps.length > 0 ? `${side}: ${gaps.join(", ")}` : ""
}

function trialsOf(runs: ExpectationScore[], planned: number | null): Trials {
  const judged = runs.filter(({ decided }) => decided)
  const count = (wanted: Trial) => runs.filter(({ trial }) => trial === wanted).length
  return {
    planned,
    recorded: runs.length,
    judged: judged.length,
    completed: judged.length - count(Trial.Unresolved),
    asked: judged.filter(({ asked }) => asked).length,
    right: count(Trial.Right),
    met: runs.filter(({ trial, outcome }) => trial === Trial.Right && outcome === Outcome.Pass).length,
    wrong: count(Trial.Wrong),
    unresolved: count(Trial.Unresolved),
    reader: count(Trial.Reader),
  }
}
