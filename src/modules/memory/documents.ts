import { type Belief, type BeliefRef, beliefKey, type VectorSpace } from "../../../contracts"
import type { IndexedBelief } from "./ports"

// The text that lexical and semantic search compare. The four dimensions, nothing else: neither kind, state nor
// confidence is something a query should match on.
export function indexedText({ subject, aspect, claim, scope }: Pick<Belief, "subject" | "aspect" | "claim" | "scope">) {
  return `${subject}\n${aspect}\n${claim}\n${scope}`
}

export function toIndexed(belief: Belief): IndexedBelief {
  return {
    ref: refOf(belief),
    state: belief.state,
    text: indexedText(belief),
    premises: belief.basis.premise_refs.map(({ belief_id, revision }) => ({ belief_id, revision })),
    sources: [...new Set(belief.basis.source_refs.map(ref => ref.source_id))],
  }
}

export const refOf = ({ id, revision }: Pick<Belief, "id" | "revision">): BeliefRef => ({ belief_id: id, revision })

// Vectors are comparable only if every field matches.
const fieldsOf = (space: VectorSpace) =>
  JSON.stringify([
    space.backend,
    space.model,
    space.modelRevision,
    space.dimensions,
    space.pooling,
    space.normalized,
    space.preprocessing,
  ])

export const sameSpace = (a: VectorSpace, b: VectorSpace) => fieldsOf(a) === fieldsOf(b)

// Names a generation of the index after its space, in storage and in Trace.
export async function spaceId(space: VectorSpace): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fieldsOf(space)))
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")
  return `vs-${hex.slice(0, 16)}`
}

export const keysOf = (refs: BeliefRef[]) => refs.map(beliefKey)
