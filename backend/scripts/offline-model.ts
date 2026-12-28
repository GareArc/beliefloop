// SCRIPT. A deterministic stand-in for the model of the offline evaluation. It reads the expectations of a case and
// answers with them from the records that it was really shown, so a score says nothing about a model. A record that the
// code did not find, open or show cannot be cited, and that is what the offline evaluation makes visible.
import type { ModelGateway, ModelMessage } from "@beliefloop/contracts"
import type { Case, Expectation } from "../evals/skeptic/evaluation"
import { ScriptedModel } from "../tests/doubles/model"
import { ask, recordsIn, seedAnswer } from "../tests/investigation-harness"
import type { DreamCase, DreamExpectation } from "./dream-case"
import type { OutcomeExpectation } from "./outcome-case"

export const SCRIPT = "simulated/scripted"
const RATIONALE = "SCRIPT: as the labels of the case expect"
const MAX_CITED = 12

type Answer = (messages: ModelMessage[]) => unknown
// The claim of a record by its name.
export type Claims = Record<string, string>

// Gives the first answer that has the form that this request asks for. It reports no usage, because it has none.
export const scripted = (answers: Answer[]): ModelGateway => ({
  generate(request, context) {
    const output = answers.map(answer => answer(request.messages)).find(answer => request.output.safeParse(answer).success)
    return new ScriptedModel([{ output }]).generate(request, context)
  },
})

const seedsIn = (messages: ModelMessage[]) => [...new Map(recordsIn(messages).filter(({ key }) => key.startsWith("S")).map(record => [record.key, record])).values()]
const plan: Answer = messages => ({ seeds: seedsIn(messages).map(({ key, subject, aspect }) => ({ seed: key, questions: [], queries: [`${subject} ${aspect}`] })) })
const shownIn = (messages: ModelMessage[], claims: Claims) => (names: string[]): string[] =>
  names.flatMap(name => recordsIn(messages).find(({ claim }) => claim === claims[name])?.key ?? [])
const question = (about: string, others: string[]) => ({ comparison: "different", evidence: [about, ...others], questions: [{ about, evidence: others, against: others[0] ?? null, ...ask({ question: "SCRIPT: Is this intended?", reason: RATIONALE }) }] })

export const outcomeScript = ({ status, outputs, aligned }: OutcomeExpectation) =>
  scripted([
    plan,
    messages => ({
      results: seedsIn(messages).map(({ key }) => {
        const rules = recordsIn(messages).filter(record => record.kind === "asserted" && !record.key.startsWith("S")).map(rule => rule.key).slice(0, 1)
        const decided = outputs
          ? question(key, rules)
          : status === "unresolved" ? { comparison: "insufficient", evidence: [key], unknown: "SCRIPT: a fact is missing" }
          : aligned ? { comparison: "consistent", evidence: [key, ...rules], rule: rules[0] ?? null } : {}
        return seedAnswer(key, { rationale: RATIONALE, ...decided })
      }),
    }),
  ])

// Serves the Investigator, the Skeptic and the final review of one case.
export function skepticScript({ candidate }: Case, { publish, focal, against, verdicts }: Expectation, claims: Claims): ModelGateway {
  const judge: Answer = messages => {
    const shown = shownIn(messages, claims)
    return { results: seedsIn(messages).map(({ key, claim }) => seedAnswer(key, { rationale: RATIONALE, ...(publish && claim === claims[focal] && question(key, shown(against))) })) }
  }
  const review: Answer = messages => {
    const isPrepared = messages.some(({ content }) => JSON.stringify(content).includes(JSON.stringify(JSON.stringify(candidate.question)).slice(1, -1)))
    const verdict = !isPrepared && publish ? "stands" : verdicts[0]!
    const sides = shownIn(messages, claims)([focal, ...against])
    const all = recordsIn(messages).filter(({ claim }) => claim).map(({ key }) => key)
    const evidence = [...new Set(verdict === "stands" ? sides : [...sides, ...all])].slice(0, MAX_CITED)
    return { verdict, rationale: RATIONALE, evidence, link: verdict === "stands" ? { kind: "differs", records: sides } : null }
  }
  return scripted([plan, judge, review])
}

export function dreamScript({ target }: DreamCase, { result, retired }: DreamExpectation, claims: Claims): ModelGateway {
  return scripted([
    messages => {
      const shown = shownIn(messages, claims)
      const key = (name: string) => shown([name])[0]
      const answer = { rationale: RATIONALE }
      if (result === "consolidated") {
        const others = shown(Object.keys(retired).filter(name => name !== target))
        return others.length > 0 ? { ...answer, merge: { with: others, scope: "same", wording_of: "S1", reason: RATIONALE } } : answer
      }
      const retire = Object.entries(retired).flatMap(([name, by]) => {
        if (!key(name)) return []
        if (by === null) return [{ record: key(name), because: "lost_premise", reason: RATIONALE }]
        return key(by) ? [{ record: key(name), by: key(by), because: "stated", quote: claims[by], scope: "same", reason: RATIONALE }] : []
      })
      return { ...answer, retire }
    },
  ])
}
