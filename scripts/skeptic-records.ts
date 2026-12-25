import { ActorKind, type BeliefRef, type LifecycleManager, MutationStatus, MutationType } from "../contracts"
import type { Capture } from "../evals/skeptic/evaluation"
import { humanCapture } from "../src/modules/ingestion"

// Commits records that a person wrote, as a Provider would. Each cites its own line of the capture, or the conclusion of
// a discussion. Returns the references by the names of the records.
export async function admitCapture(core: Pick<LifecycleManager, "commit">, { id, location, discussion, beliefs }: Capture, now: Date): Promise<Map<string, BeliefRef>> {
  const actor = { kind: ActorKind.Provider, id: ActorKind.Provider }
  const turns = discussion?.map(({ speaker, text }) => ({ speaker: { kind: ActorKind.Human, id: speaker }, text }))
  const conversation = turns && humanCapture({ submissionId: id, author: turns.at(-1)!.speaker, turns, reviewId: `ticket-${id}`, target: { belief_id: `belief-${id}`, revision: 1 } })
  const bytes = new TextEncoder().encode(conversation?.text ?? beliefs.map(({ claim }) => `${claim}\n`).join(""))
  const content_hash = `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`
  const source = { id: `source-${id}`, media_type: "text/plain", content_hash, captured_at: now.toISOString(), origin: { location }, coverage: "The complete file" }
  const mutations = beliefs.map(({ name: _, ...stated }, line) => {
    const locator = conversation ? `L${conversation.contribution.start}-L${conversation.contribution.end}` : `L${line + 1}`
    const basis = { source_refs: [{ source_id: source.id, locator }], premise_refs: [], reason: "The line states it" }
    return { type: MutationType.Create, draft: { ...stated, state: "active" as const, confidence: "high" as const, basis } }
  })
  const result = await core.commit({ operation_id: `admit-${id}`, actor, causes: [], sources: [{ source, bytes }], mutations }, { actor })
  if (result.status !== MutationStatus.Committed) throw new Error(`${id} was ${result.status}`)
  return new Map(result.commit.changes.map(({ after }, index) => [beliefs[index]!.name, after]))
}
