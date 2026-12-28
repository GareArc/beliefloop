// A state that the provider refused, or that never ended, gives no result. This file finds such states and takes them
// out of a score. The scorer itself knows nothing about it.
import { TraceEventName } from "@beliefloop/contracts"
import { type Branch, type StateRecord, WORLDS } from "./eval-gate3-run"
import type { Check, RepetitionScore } from "./eval-gate3-score"

const REFUSED = /HTTP 40[12]\b/
const refusedCalls = ({ runs }: StateRecord) =>
  runs.flatMap(({ events }) => events).filter(({ name, data }) => name === TraceEventName.CallEnded && REFUSED.test((data as { failure?: { message: string } | null }).failure?.message ?? "")).length

// The invalid states by name, with the reason. Without any refusal and with a process that ended by itself there are
// none: a state without a record is then a failure of the runner, and it stays one.
export function invalidIn(records: StateRecord[], branches: Pick<Branch, "name">[], hasEnded: boolean): Map<string, string> {
  const invalid = new Map<string, string>()
  for (const record of records) {
    const refused = refusedCalls(record)
    if (refused > 0) invalid.set(record.name, `the provider refused ${refused} of its calls`)
    else if (REFUSED.test(record.error ?? "")) invalid.set(record.name, "it was stopped after the provider refused a call")
  }
  for (const { name, origin } of records) if (origin && invalid.has(origin.name) && !invalid.has(name)) invalid.set(name, `it started from ${origin.name}, which is invalid`)
  if (hasEnded && invalid.size === 0) return invalid
  for (const { name } of branches) if (!records.some(record => record.name === name)) invalid.set(name, "it was cut off before its end")
  return invalid
}

// These need all three worlds. The other checks of the group look at each state, so they still say something.
const NEEDS_WORLDS = ["the three worlds start from identical databases", "a clone finds the same as its original", "the incoming change is the same in every world", "every world used the same instructions and tools"]

export function withoutInvalid(score: RepetitionScore, invalid: ReadonlyMap<string, string>): RepetitionScore {
  if (invalid.size === 0) return score
  const unjudged = (check: Check, detail: string): Check => ({ ...check, passed: null, detail: `invalid: ${detail}` })
  const missing = WORLDS.filter(name => invalid.has(name))
  return {
    ...score,
    passed: false,
    group: score.group.map(check => (missing.length > 0 && NEEDS_WORLDS.includes(check.name) ? unjudged(check, `no valid world ${missing.join(", ")}`) : check)),
    states: score.states.map(state => (invalid.has(state.name) ? { ...state, checks: state.checks.map(check => unjudged(check, invalid.get(state.name)!)) } : state)),
  }
}
