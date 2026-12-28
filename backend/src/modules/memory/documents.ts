import { type Belief, type BeliefRef, beliefKey, type EmbeddingModel, refOf, type VectorSpace } from "@beliefloop/contracts"
import type { Encoders, IndexedBelief } from "./ports"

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
    premises: belief.basis.premise_refs,
    sources: [...new Set(belief.basis.source_refs.map(ref => ref.source_id))],
  }
}

// The order of records that nothing else ranks: by what they say, then by the captures they cite. The ID of a Belief is random,
// so it decides last, and only between records that say the same and cite the same captures. The store sorts the ranked
// channels by the same rule in SQL. It prefers no record for a reason. It only prefers the same one every time.
export function byContent(a: IndexedBelief, b: IndexedBelief): number {
  return compare(a.text, b.text) || compare(JSON.stringify(a.sources), JSON.stringify(b.sources)) || compare(a.ref.belief_id, b.ref.belief_id)
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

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

// One model for good is the simplest choice.
export const toEncoders = (encoder: EmbeddingModel | Encoders, prior: EmbeddingModel[] = []): Encoders =>
  "embed" in encoder ? { now: async () => encoder, forSpace: async space => [encoder, ...prior].find(candidate => sameSpace(candidate.space, space)) ?? null } : encoder

// Names a generation of the index after its space, in storage and in Trace.
export async function spaceId(space: VectorSpace): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fieldsOf(space)))
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")
  return `vs-${hex.slice(0, 16)}`
}

export const keysOf = (refs: BeliefRef[]) => refs.map(beliefKey)
