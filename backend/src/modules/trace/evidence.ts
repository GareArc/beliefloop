import {
  type Basis,
  beliefKey,
  type BeliefRef,
  type BeliefState,
  type Candidate,
  evidenceOf,
  type OutputPosition,
  referencesIn,
  SeedStatus,
  type SourceRef,
  type Timestamp,
  type TraceEvent,
  TraceEventName,
  type TraceRef,
  type ValueOf,
} from "@beliefloop/contracts"
import { dataOf } from "./links"

// How far one record came in a run. A search returned it, a read opened it, or the Basis of an output cites it.
export const EvidenceStage = { Hit: "hit", Opened: "opened", Adopted: "adopted" } as const
export type EvidenceStage = ValueOf<typeof EvidenceStage>

// What a record was used for: a Seed of an investigation, or the candidate of a review.
export type EvidenceSubject = { seed: BeliefRef } | { candidate: Candidate }
// `unknown` if the run worked on several Seeds and nothing recorded says for which of them it made the call.
export type EvidenceAttribution = EvidenceSubject[] | "unknown"

// The state of a Belief in a recorded read, and the time of that event.
export type ObservedState = { state: BeliefState; at: Timestamp }

export type EvidenceUse = {
  record: { belief: BeliefRef } | { source: SourceRef }
  // The furthest stage that is recorded.
  stage: EvidenceStage
  // The calls that returned the record. A citation of some lines can come from a read of more lines, and then the record
  // with the wider lines names the call.
  calls: TraceRef[]
  // Of a Belief that a call opened, the last time. Null for every other record.
  observed: ObservedState | null
  attribution: EvidenceAttribution
}

type Binding = { subject: EvidenceSubject; output: OutputPosition | null; basis: Basis | undefined; reads: TraceRef[] }

// What each recorded decision says about its own evidence. A Seed without outputs and evidence still counts as a Seed.
function bindingsOf(events: TraceEvent[]): Binding[] {
  const judged = dataOf(events, TraceEventName.JudgmentRecorded).flatMap(judgment =>
    judgment.results.flatMap((result, resultIndex): Binding[] => {
      const subject = { seed: result.seed }
      const own = result.status === SeedStatus.Covered ? result : { basis: undefined, reads: undefined }
      return [
        { subject, output: null, basis: own.basis, reads: own.reads ?? [] },
        ...[...result.outputs.keys()].map(outputIndex => {
          const output = { resultIndex, outputIndex }
          return { subject, output, ...evidenceOf(judgment, output) }
        }),
      ]
    }),
  )
  const reviewed = dataOf(events, TraceEventName.DispositionRecorded).map(
    (disposition): Binding => ({
      subject: { candidate: disposition.candidate },
      output: null,
      basis: "basis" in disposition ? disposition.basis : undefined,
      reads: disposition.reads,
    }),
  )
  return [...judged, ...reviewed]
}

const sourceKey = ({ source_id, locator }: SourceRef) => `${source_id} ${locator ?? ""}`
const callKey = ({ runId, sequence }: TraceRef) => `${runId} ${sequence}`
const subjectsOf = (bindings: Binding[]) => [
  ...new Map(bindings.map(({ subject }) => [JSON.stringify(subject), subject])).values(),
]

// What these events saw of each Belief that they opened, by its key. The last read of a Belief counts. A search hit shows
// no state, so it is none.
export function observationsIn(events: TraceEvent[]): Map<string, ObservedState> {
  const observed = new Map<string, ObservedState>()
  for (const event of events) {
    for (const { ref, state } of referencesIn(event)?.beliefs ?? []) {
      const known = observed.get(beliefKey(ref))
      if (!known || known.at <= event.timestamp) observed.set(beliefKey(ref), { state, at: event.timestamp })
    }
  }
  return observed
}

// How the events of one run used each record, for a view of the run. With `output`, for a view of the question at that
// position: only what this question cites is adopted, and what another output cites was only opened for it.
// It repeats what was recorded and concludes nothing. Where one read served several Seeds, it says `unknown`.
export function evidenceUses(events: TraceEvent[], output?: OutputPosition): EvidenceUse[] {
  const bindings = bindingsOf(events)
  const observed = observationsIn(events)
  const uses = new Map<string, EvidenceUse>()
  const note = (record: EvidenceUse["record"], stage: EvidenceStage, call?: TraceRef) => {
    const key = "belief" in record ? `belief ${beliefKey(record.belief)}` : `source ${sourceKey(record.source)}`
    const use = uses.get(key) ?? { record, stage, calls: [], observed: ("belief" in record && observed.get(beliefKey(record.belief))) || null, attribution: "unknown" }
    const order = Object.values(EvidenceStage)
    if (order.indexOf(stage) > order.indexOf(use.stage)) use.stage = stage
    if (call && !use.calls.some(known => callKey(known) === callKey(call))) use.calls.push(call)
    uses.set(key, use)
    return use
  }

  for (const event of events) {
    const call = { runId: event.runId, sequence: event.sequence }
    const { candidates = [], beliefs = [], sources = [] } = referencesIn(event) ?? {}
    for (const belief of candidates) note({ belief }, EvidenceStage.Hit, call)
    for (const { ref } of beliefs) note({ belief: ref }, EvidenceStage.Opened, call)
    for (const { ref } of sources) note({ source: ref }, EvidenceStage.Opened, call)
  }

  // Nobody but the only subject can have been the reason for a call. Among several, only a call that one of them alone
  // names is known.
  const all = subjectsOf(bindings)
  const reasonFor = (calls: TraceRef[]): EvidenceAttribution => {
    if (all.length === 1) return all
    const naming = calls.map(call => subjectsOf(bindings.filter(({ reads }) => reads.some(read => callKey(read) === callKey(call)))))
    return naming.length > 0 && naming.every(subjects => subjects.length === 1)
      ? subjectsOf(naming.flat().map(subject => ({ subject, output: null, basis: undefined, reads: [] })))
      : "unknown"
  }
  for (const use of uses.values()) use.attribution = reasonFor(use.calls)

  const isShown = ({ output: position }: Binding) =>
    !output || (position?.resultIndex === output.resultIndex && position.outputIndex === output.outputIndex)
  const adopted = new Map<EvidenceUse, Binding[]>()
  for (const binding of bindings.filter(isShown)) {
    const { premise_refs = [], source_refs = [] } = binding.basis ?? {}
    const records = [...premise_refs.map(belief => ({ belief })), ...source_refs.map(source => ({ source }))]
    for (const record of records) {
      const use = note(record, EvidenceStage.Adopted)
      adopted.set(use, [...(adopted.get(use) ?? []), binding])
    }
  }
  for (const [use, citing] of adopted) use.attribution = subjectsOf(citing)
  return [...uses.values()]
}
