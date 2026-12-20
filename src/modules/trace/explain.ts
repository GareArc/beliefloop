import {
  type Belief,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  ProjectionReadResult,
  referencesIn,
  SearchResult,
  type Source,
  type SourceRef,
  TraceEventName,
  type TraceResolution,
} from "../../../contracts"
import { dataOf, findMissingLinks, type MissingLink, productionOf } from "./links"

export type Explanation = {
  // Its `claim`, `scope` and `basis.reason` are the recorded words.
  belief: Belief
  // Every other revision that it rests on, directly or through a premise.
  cited: Record<BeliefKind, Belief[]>
  // The exact citations of the Belief and of everything in `cited`.
  sources: { ref: SourceRef; source: Source }[]
  unknowns: {
    // How far the searches behind this revision could see.
    searched: Omit<ProjectionReadResult, "hits" | "native_context">[]
    // Sources that the calls behind this revision returned incomplete.
    cut: SourceRef[]
    unavailable: TraceResolution["unavailable"]
    missing: MissingLink[]
  }
}

// A view of what `resolve({ belief: ref })` returned. It reads nothing else. Null if that did not find the revision.
export function explain(ref: BeliefRef, resolution: TraceResolution): Explanation | null {
  const beliefs = new Map(
    resolution.beliefs.map(belief => [beliefKey({ belief_id: belief.id, revision: belief.revision }), belief]),
  )
  const belief = beliefs.get(beliefKey(ref))
  if (!belief) return null

  // A Set also iterates over what is added on the way, and holds each revision once.
  const resting = new Set([belief])
  for (const { basis } of resting) {
    for (const premise of basis.premise_refs) {
      const found = beliefs.get(beliefKey(premise))
      if (found) resting.add(found)
    }
  }
  const citedAs = (kind: BeliefKind) => [...resting].filter(other => other !== belief && other.kind === kind)

  const sources = new Map(resolution.sources.map(source => [source.id, source]))
  const citations = new Map(
    [...resting]
      .flatMap(({ basis }) => basis.source_refs)
      .map(cited => [`${cited.source_id} ${cited.locator ?? ""}`, cited]),
  )
  return {
    belief,
    cited: {
      [BeliefKind.Observed]: citedAs(BeliefKind.Observed),
      [BeliefKind.Asserted]: citedAs(BeliefKind.Asserted),
      [BeliefKind.Inferred]: citedAs(BeliefKind.Inferred),
    },
    sources: [...citations.values()].flatMap(cited => {
      const source = sources.get(cited.source_id)
      return source ? [{ ref: cited, source }] : []
    }),
    unknowns: { ...limitsOf(belief, resolution), unavailable: resolution.unavailable, missing: findMissingLinks(resolution) },
  }
}

const CONTRIBUTIONS = [
  SearchResult.transform(({ contributions }) => contributions),
  ProjectionReadResult.transform(result => [result]),
]

function limitsOf(belief: Belief, { commits, events }: TraceResolution): Pick<Explanation["unknowns"], "searched" | "cut"> {
  const ref = { belief_id: belief.id, revision: belief.revision }
  const isChange = ({ after }: { after: BeliefRef }) => beliefKey(after) === beliefKey(ref)
  const commit = commits.find(({ changes }) => changes.some(isChange))
  const named = (commit && productionOf(commit, commit.changes.findIndex(isChange), belief, events)?.reads) ?? []
  // `referencesIn` leaves out failed calls and model answers, which can look like a search result.
  const reads = events
    .filter(({ runId, sequence }) => named.some(read => read.runId === runId && read.sequence === sequence))
    .flatMap(event => {
      const returned = referencesIn(event)
      return returned ? [{ event, returned }] : []
    })
  const outputs = dataOf(reads.map(({ event }) => event), TraceEventName.CallEnded).map(({ output }) => output)
  return {
    searched: outputs
      .flatMap(output => CONTRIBUTIONS.flatMap(schema => schema.safeParse(output).data ?? []))
      .map(({ hits: _hits, native_context: _context, ...index }) => index),
    cut: reads.flatMap(({ returned }) => returned.sources.filter(({ complete }) => !complete).map(source => source.ref)),
  }
}
