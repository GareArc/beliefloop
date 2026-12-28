import { z } from "zod"
import {
  type Basis,
  type Belief,
  type BeliefDraft,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  BeliefState,
  Confidence,
  hasDuplicates,
  type Maintenance,
  MutationType,
  refOf,
  type SourceRef,
  Text,
  type ValueOf,
} from "@beliefloop/contracts"
import type { Evidence, Key } from "../investigation"

const Because = { NewVersion: "new_version", Stated: "stated", Contradicted: "contradicted", LostPremise: "lost_premise" } as const
type Because = ValueOf<typeof Because>
// How the scope of the newer record relates to that of the outdated one.
const Scope = { Same: "same", Wider: "wider", Narrower: "narrower", Different: "different", Unclear: "unclear" } as const

const MAX_CHANGED = 5

export const DreamAnswer = z.object({
  rationale: Text.describe("Why these changes, or why nothing is to be changed"),
  retire: z
    .array(
      z.object({
        record: z.string().describe("Key of the outdated record"),
        because: z.enum(Because),
        by: z.string().nullish().describe('Key of the record that replaced or refutes it. Null only for "lost_premise"'),
        scope: z.enum(Scope).nullish().describe('The scope of "by" compared with the scope of "record"'),
        quote: z.string().nullish().describe('For "stated": the exact words from the newer record or its source'),
        reason: Text.describe("What changed and which record shows it"),
        correction: z.object({ claim: Text, evidence: z.array(z.string()).min(1).max(12), reason: Text }).nullish(),
      }),
    )
    .max(MAX_CHANGED)
    .default([]),
  merge: z
    .object({
      with: z.array(z.string()).min(1).max(MAX_CHANGED),
      scope: z.enum(Scope).describe('How the scopes compare. Only "same" allows a merge'),
      wording_of: z.string().describe("Key of the record whose words are kept"),
      reason: Text,
    })
    .nullish(),
})
export type DreamAnswer = z.infer<typeof DreamAnswer>
type Retirement = DreamAnswer["retire"][number]
type Merge = NonNullable<DreamAnswer["merge"]>

export const TARGET: Key = "S1"

// The fragments that were opened of the sources that a Belief cites.
export type FragmentsOf = (key: Key) => Key[]

type Changes = Maintenance["changes"]

// Turns the answer into the changes to submit, or says why code does not accept them. What a record means and how scopes
// compare is the judgment of the model. Everything that can be checked without understanding is checked here.
export function toChanges(evidence: Evidence, fragmentsOf: FragmentsOf, { retire, merge }: DreamAnswer): { changes: Changes; problems: string[] } {
  const problems = [
    ...retire.flatMap(retirement => findRetirementProblem(evidence, fragmentsOf, retirement) ?? []),
    ...((merge && findMergeProblem(evidence, merge)) ?? []),
  ]
  const changed = [...retire.map(({ record }) => record), ...(merge ? [TARGET, ...merge.with] : [])]
  if (hasDuplicates(changed, key => key)) problems.push("a record can be named in one change only")
  const replacing = retire.flatMap(({ by }) => by ?? [])
  if (replacing.some(key => changed.includes(key))) problems.push("what replaces a record cannot be withdrawn or merged itself")
  if (problems.length > 0) return { changes: [], problems }

  const changes: Changes = []
  for (const retirement of retire) changes.push(...retirementOf(evidence, fragmentsOf, retirement, changes.length))
  if (merge) changes.push(...mergeOf(evidence, merge, changes.length))
  return { changes, problems }
}

// Whether this Belief was Active when it was opened.
export const isActive = (evidence: Evidence, key: Key): boolean => evidence.beliefOf(key)?.state === BeliefState.Active
const activeOf = (evidence: Evidence, key: Key): Belief | null => (isActive(evidence, key) ? evidence.beliefOf(key)! : null)

function findRetirementProblem(evidence: Evidence, fragmentsOf: FragmentsOf, retirement: Retirement): string | null {
  const { record, because, by, scope, correction } = retirement
  const outdated = activeOf(evidence, record)
  if (!outdated) return `${record} is no current record that you were shown`
  if (record !== TARGET && by !== TARGET) return `only ${TARGET} can be withdrawn, or a record that ${TARGET} replaced`
  if (record === by) return `${record} cannot replace itself`
  const isInferred = outdated.kind === BeliefKind.Inferred
  if (correction && !(isInferred && record === TARGET)) return `only ${TARGET} can be corrected, and only if it is inferred`
  if (correction && correction.evidence.some(key => key === record || evidence.beliefOf(key)?.state === BeliefState.Retired)) {
    return `the correction of ${record} has to rest on other records, and only on current ones`
  }
  if (correction) {
    const [unread] = evidence.cite(correction.evidence, TARGET).problems
    if (unread) return unread
  }

  if (because === Because.LostPremise) {
    if (!isInferred) return `${record} is ${outdated.kind} and rests on its source, so it cannot lose a premise`
    return hasLostPremise(evidence, outdated) ? null : `no record that ${record} rests on was withdrawn`
  }
  const newer = by ? activeOf(evidence, by) : null
  if (!newer || newer.kind === BeliefKind.Inferred) return `"${because}" needs a current observed or asserted record in "by"`
  if (isInferred) {
    // Such a premise was known when somebody drew the conclusion from it, so it shows nothing new.
    if (outdated.basis.premise_refs.some(({ belief_id }) => belief_id === newer.id)) return `${record} was concluded from ${by}, so ${by} does not refute it`
    return scope === Scope.Same || scope === Scope.Wider ? null : `"scope" is ${scope ?? "missing"}, so ${by} does not refute all of ${record}`
  }

  if (newer.kind !== outdated.kind) return `${by} is ${newer.kind} and ${record} is ${outdated.kind}. Neither replaces the other`
  if (because === Because.NewVersion) {
    if (!isLaterVersion(evidence, fragmentsOf, by!, record)) return `${by} does not come from a later version of the document of ${record}`
    return scope === Scope.Same ? null : `"new_version" needs the same scope, and "scope" is ${scope ?? "missing"}`
  }
  if (because !== Because.Stated) return `${record} is ${outdated.kind}, so it needs "new_version" or "stated"`
  if (scope !== Scope.Same && scope !== Scope.Wider) return `"scope" is ${scope ?? "missing"}, so ${by} does not replace all of ${record}`
  if (isLaterVersion(evidence, fragmentsOf, record, by!) || newer.created_watermark < outdated.created_watermark) return `${by} is older than ${record}`
  return isQuoted(evidence, fragmentsOf, by!, retirement.quote) ? null : `"quote" does not hold exact words of ${by} or of its source`
}

function findMergeProblem(evidence: Evidence, { with: others, scope, wording_of }: Merge): string[] | null {
  const members = [TARGET, ...others]
  const records = members.map(key => activeOf(evidence, key))
  if (records.some(record => record?.kind !== BeliefKind.Inferred)) return ["only current inferred records that you were shown can be merged"]
  if (!members.includes(wording_of)) return ['"wording_of" has to be one of the merged records']
  if (scope !== Scope.Same) return [`records are merged only in the same scope, and "scope" is ${scope}`]
  const ids = new Set(records.map(record => record!.id))
  // The one that would remain could not rest on itself.
  if (records.some(record => record!.basis.premise_refs.some(({ belief_id }) => ids.has(belief_id)))) return ["one of these records rests on another one, so they are not the same conclusion"]
  return null
}

export const hasLostPremise = (evidence: Evidence, { basis }: Belief): boolean =>
  basis.premise_refs.some(ref => evidence.beliefOf(evidence.keyOf(ref))?.state === BeliefState.Retired)

// Whether `newer` cites a later version of a document that `older` cites. Versions of documents are whole numbers.
function isLaterVersion(evidence: Evidence, fragmentsOf: FragmentsOf, newer: Key, older: Key): boolean {
  const versionsOf = (key: Key) =>
    fragmentsOf(key).flatMap(fragment => {
      const { location, version = "" } = evidence.fragmentOf(fragment)!.source.origin
      return /^\d+$/.test(version) ? [{ location, version: Number(version) }] : []
    })
  const earlier = versionsOf(older)
  return versionsOf(newer).some(({ location, version }) => earlier.some(old => old.location === location && old.version < version))
}

// Too short to say anything.
const MIN_QUOTE = 8
const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim()

function isQuoted(evidence: Evidence, fragmentsOf: FragmentsOf, key: Key, quote: string | null | undefined): boolean {
  const words = plain(quote ?? "")
  const texts = [evidence.beliefOf(key)!.claim, ...fragmentsOf(key).map(fragment => evidence.fragmentOf(fragment)!.text)]
  return words.length >= MIN_QUOTE && texts.some(text => plain(text).includes(words))
}

// `at` is the place of the first of these changes in the batch.
function retirementOf(evidence: Evidence, fragmentsOf: FragmentsOf, retirement: Retirement, at: number): Changes {
  const { record, by, reason, quote, because, correction } = retirement
  const outdated = evidence.beliefOf(record)!
  const cited = [record, ...(by ? [by, ...fragmentsOf(by)] : [])]
  const named = (text: string, keys: Key[]) => evidence.withNames(text, keys)
  const why = named(reason, [record, ...(by ? [by] : [])])
  const stated = because === Because.Stated && quote ? `${why.replace(/[\s.]*$/, "")}. It says: "${quote.trim()}"` : why
  const retire = { type: MutationType.Retire, target: refOf(outdated), reason: stated } as const
  const { reads } = evidence.cite(cited, TARGET)
  if (!correction) {
    return [{ mutation: { ...retire, ...(by && { replacement: { ref: refOf(evidence.beliefOf(by)!) } }) }, reads }]
  }
  const { source_refs, premise_refs, reads: read } = evidence.cite(correction.evidence, TARGET)
  // Everything but the claim stays, so a correction cannot say more, or say it more surely.
  const draft = draftOf(outdated, { source_refs, premise_refs, reason: named(correction.reason, correction.evidence) })
  return [
    { mutation: { type: MutationType.Create, draft: { ...draft, claim: named(correction.claim, correction.evidence) } }, reads: read },
    { mutation: { ...retire, replacement: { mutationIndex: at } }, reads },
  ]
}

// The words of one member and the evidence of all. If one of them already rests on everything, it stays and the others
// go, so merging what was merged before creates nothing.
function mergeOf(evidence: Evidence, { with: others, wording_of, reason }: Merge, at: number): Changes {
  const keys = [TARGET, ...others]
  const members = keys.map(key => evidence.beliefOf(key)!)
  const basis = unionOf(members.map(({ basis }) => basis))
  const { reads } = evidence.cite(keys, TARGET)
  const retire = (belief: Belief, replacement: { ref: BeliefRef } | { mutationIndex: number }): Changes[number] => ({
    mutation: { type: MutationType.Retire, target: refOf(belief), reason: `Another record makes the same claim. ${evidence.withNames(reason, keys)}`, replacement },
    reads,
  })
  const complete = members.find(member => sizeOf(member.basis) === sizeOf(basis))
  if (complete) return members.filter(member => member !== complete).map(member => retire(member, { ref: refOf(complete) }))
  const order = [Confidence.Low, Confidence.Medium, Confidence.High] as Confidence[]
  const confidence = order.find(level => members.some(member => member.confidence === level))!
  const draft = { ...draftOf(evidence.beliefOf(wording_of)!, basis), confidence }
  return [{ mutation: { type: MutationType.Create, draft }, reads }, ...members.map(member => retire(member, { mutationIndex: at }))]
}

const draftOf = ({ subject, aspect, claim, scope, confidence }: Belief, basis: Basis): BeliefDraft => ({
  subject,
  aspect,
  claim,
  scope,
  kind: BeliefKind.Inferred,
  confidence,
  basis,
})

const sourceKey = ({ source_id, locator }: SourceRef) => `${source_id} ${locator ?? ""}`
const distinct = <T>(items: T[], key: (item: T) => string): T[] => [...new Map(items.map(item => [key(item), item])).values()]
const unionOf = (all: Basis[]): Basis => ({
  source_refs: distinct(all.flatMap(({ source_refs }) => source_refs), sourceKey),
  premise_refs: distinct(all.flatMap(({ premise_refs }) => premise_refs), beliefKey),
  reason: [...new Set(all.map(({ reason }) => reason))].join(" "),
})
const sizeOf = ({ source_refs, premise_refs }: Basis) => new Set([...source_refs.map(sourceKey), ...premise_refs.map(beliefKey)]).size
