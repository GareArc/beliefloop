// The frozen corpus format of the joint evaluation: what the Providers admitted once, with the captured text and every
// citation. A corpus can be committed again through Lifecycle, whole or without some captures.
import * as contracts from "../contracts"
import {
  ActorKind,
  type Belief,
  BeliefDraft,
  beliefKey,
  BeliefRef,
  type JudgmentOutput,
  MutationStatus,
  MutationType,
  type OutputType,
  type PreparedSource,
  ReadStatus,
} from "../contracts"
import type { Application } from "../src/composition"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"

type Evidence = { fixture: string; locator: string | null; cited: string }
export type Head = Pick<BeliefDraft, "kind" | "confidence" | "subject" | "aspect" | "claim" | "scope"> & {
  // In the words of the contract that froze it.
  state: string
  ref: string
  fixture: string
  reason: string
  evidence: Evidence[]
}
export type Capture = { fixture: string; source: PreparedSource["source"]; text: string }
export type Corpus = { note: string; captures: Capture[]; heads: Head[]; canonicalWatermark: number; projection: unknown; deliveries: unknown[] }

// A draft as it was frozen, or with the only state of a new write where the contract no longer has the frozen one (#58).
// The frozen files stay as they are.
export function currentDraft(frozen: Omit<BeliefDraft, "state"> & { state: string }): BeliefDraft {
  const kept = BeliefDraft.safeParse(frozen)
  return kept.success ? kept.data : BeliefDraft.parse({ ...frozen, state: "active" })
}

// The question of a stub, with the classification that the contract requires since #58 and refuses before it. Write the
// field in place once #58 is merged.
type Question = Extract<JudgmentOutput, { type: typeof OutputType.Review }>
export const currentQuestion = (question: Question): Question => ({
  ...question,
  ...("Classification" in contracts && { classification: "open_question" as const }),
})

// ---- What Gate 3 reserves
//
// The incoming change and the statement that a preserved corpus holds beside it. Every step leaves them out unless its
// caller names this option, which only a historical comparison needs.
export const RESERVED_CAPTURES = ["S-04", "human"]
export const FULL_REPLAY_OPTION = "include-gate3-reserved"
export const DEFAULT_SEED = "S-05"
export const FULL_REPLAY_WARNING =
  `WARNING: --${FULL_REPLAY_OPTION} is a full historical replay. It uses the captures ${RESERVED_CAPTURES.join(" and ")}, which are reserved for Gate 3. ` +
  "Show neither them nor these results to an Investigator or to anybody who tunes one, and record in issue #34 that you ran it."

type Fixtures = { captures: { fixture: string }[] }
type Selection = { seed?: string; without?: string[]; isFull?: boolean }

// What a replay commits and seeds from: without the reserved captures by default.
export function selectReplay({ captures }: Fixtures, { seed = DEFAULT_SEED, without = [], isFull = false }: Selection): { seed: string; without: string[] } {
  const present = captures.map(({ fixture }) => fixture)
  const absent = without.filter(fixture => !present.includes(fixture))
  if (absent.length > 0) throw new Error(`The corpus has no ${absent.join(", ")}`)
  const reserved = isFull ? [] : RESERVED_CAPTURES.filter(fixture => present.includes(fixture))
  const selected = { seed, without: [...new Set([...without, ...reserved])] }
  refuseReserved({ captures: captures.filter(({ fixture }) => !selected.without.includes(fixture)) }, seed, isFull)
  return selected
}

// Later steps check it again, because a directory can come from an earlier version that replayed everything.
export function refuseReserved({ captures }: Fixtures, seed: string, isFull: boolean): void {
  if (isFull) return
  const used = RESERVED_CAPTURES.filter(fixture => fixture === seed || captures.some(capture => capture.fixture === fixture))
  if (used.length > 0) throw new Error(`Refused: ${used.join(" and ")} is reserved for Gate 3. Replay without it. Only a historical comparison may pass --${FULL_REPLAY_OPTION}.`)
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

export const refOf = (key: string) => {
  const [belief_id, revision] = key.split("@")
  return BeliefRef.parse({ belief_id, revision: Number(revision) })
}

export const reduceCorpus = (corpus: Corpus, without: string[]): Corpus => ({
  ...corpus,
  captures: corpus.captures.filter(({ fixture }) => !without.includes(fixture)),
  heads: corpus.heads.filter(({ fixture }) => !without.includes(fixture)),
})

// The Belief and the exact bytes that each of its citations names, read back through the Cognitive Interface.
export async function readBack(app: Application, ref: BeliefRef): Promise<{ belief: Belief; cited: { source_id: string; locator: string | null; cited: string }[] }> {
  const read = await app.memory.read.get(ref)
  if (read.status !== ReadStatus.Ok) throw new Error(`${beliefKey(ref)} has no canonical revision`)
  const cited = await Promise.all(
    read.value.belief.basis.source_refs.map(async source => {
      const fragment = await app.memory.read.readSource(source)
      if (fragment.status !== ReadStatus.Ok) throw new Error(`${beliefKey(ref)} cites bytes that cannot be read`)
      return { source_id: source.source_id, locator: source.locator ?? null, cited: decode(fragment.value.bytes) }
    }),
  )
  return { belief: read.value.belief, cited }
}

// What was admitted, as a corpus file holds it.
export async function describeAdmitted(app: Application, admitted: { fixture: string; ref: BeliefRef }[]): Promise<Pick<Corpus, "captures" | "heads">> {
  const captures = new Map<string, Capture>()
  const heads: Head[] = []
  for (const { fixture, ref } of admitted) {
    const { belief, cited } = await readBack(app, ref)
    for (const { source_id } of belief.basis.source_refs) {
      if (captures.has(source_id)) continue
      const whole = await app.memory.read.readSource({ source_id })
      if (whole.status !== ReadStatus.Ok) throw new Error(`${source_id} cannot be read`)
      captures.set(source_id, { fixture, source: whole.value.source, text: decode(whole.value.bytes) })
    }
    const { kind, state, confidence, subject, aspect, claim, scope, basis } = belief
    const evidence = cited.map(({ source_id, ...rest }) => ({ fixture: captures.get(source_id)!.fixture, ...rest }))
    heads.push({ ref: beliefKey(ref), fixture, kind, state, confidence, subject, aspect, claim, scope, reason: basis.reason, evidence })
  }
  return { captures: [...captures.values()], heads }
}

// Commits a corpus through Lifecycle, byte for byte and without a model. Returns the reference that each head has in this
// database by the one it has in the corpus.
export async function commitCorpus(app: Application, corpus: Corpus): Promise<Record<string, string>> {
  const actor = { kind: ActorKind.Provider, id: "corpus-replay" }
  const refs: Record<string, string> = {}
  for (const { fixture, source, text } of corpus.captures) {
    const own = corpus.heads.filter(head => head.fixture === fixture)
    const mutations = own.map(({ kind, state, confidence, subject, aspect, claim, scope, reason, evidence }) => {
      const source_refs = evidence.map(({ locator }) => ({ source_id: source.id, ...(locator && { locator }) }))
      return { type: MutationType.Create, draft: currentDraft({ kind, state, confidence, subject, aspect, claim, scope, basis: { source_refs, premise_refs: [], reason } }) }
    })
    const sources = [{ source, bytes: new TextEncoder().encode(text) }]
    const result = await app.core.commit({ operation_id: `replay-${source.id}`, actor, causes: [], sources, mutations }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(`${fixture}: ${JSON.stringify(result)}`)
    own.forEach((head, position) => (refs[head.ref] = beliefKey(result.commit.changes[position]!.after)))
  }
  return refs
}

// Brings the projection up to the Commit Log and reports the progress and the vector space it reached.
export async function indexCorpus(app: Application) {
  const started = performance.now()
  const report = await app.memory.sync.catchUp()
  const ms = Math.round((performance.now() - started) * 10) / 10
  const progress = await app.memory.read.waitFor((await app.core.snapshot()).watermark, 5_000)
  return { report, ms, progress, space: (await createProjectionStore(app.memoryStorage.database).indexes()).find(({ active }) => active)?.space }
}
