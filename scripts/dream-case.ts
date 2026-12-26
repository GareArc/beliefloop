// One case of evals/dream: Dream checks one record of a small Belief Space.
import { z } from "zod"
import {
  type ActorKind as Kind,
  ActorKind,
  BeliefDraft,
  beliefKey,
  type BeliefRef,
  type Commit,
  type Mutation,
  MutationStatus,
  MutationType,
  type PreparedSource,
  ReadStatus,
  Text,
  type TraceEvent,
} from "../contracts"
import { DEFAULT_SETTINGS } from "../src/composition"
import { createDream, MaintenanceResult, MaintenanceTrigger } from "../src/modules/dream"
import { eventsOf, runnerOf, type World } from "./eval-world"

const Stated = z.strictObject({ name: Text, ...BeliefDraft.shape }).pick({ name: true, subject: true, aspect: true, claim: true, scope: true })
const Capture = z.strictObject({
  id: z.string(),
  location: Text,
  version: Text.optional(),
  // `line` is what the source says, if it is not the claim itself.
  beliefs: z.array(Stated.extend({ kind: z.enum(["observed", "asserted"]), line: Text.optional() })),
})
type Capture = z.infer<typeof Capture>
const Case = z.strictObject({
  id: z.string(),
  trigger: z.enum(MaintenanceTrigger),
  target: z.string(),
  // In the order in which they are recorded.
  captures: z.array(Capture),
  inferences: z.array(Stated.extend({ premises: z.array(z.string()), reason: Text })).default([]),
  withdrawn: z.array(z.strictObject({ record: z.string(), by: z.string(), reason: Text })).default([]),
})
export type DreamCase = z.infer<typeof Case>
const Expected = z.strictObject({
  result: z.enum(MaintenanceResult),
  retired: z.record(z.string(), z.string().nullable()),
  anyReplacement: z.boolean().default(false),
})
export type DreamExpectation = z.infer<typeof Expected>
export const DreamCases = z.strictObject({ about: z.string(), background: z.array(Capture), cases: z.array(Case) })
export const DreamExpectations = z.strictObject({ about: z.string(), cases: z.record(z.string(), Expected) })

// What one run leaves on disk. `retired` has the form of the expectations, and "new" is a Belief that the run created.
// `names` has the name of each record by its Belief ID.
export type DreamRun = { case: string; repeat: number; result: MaintenanceResult | null; reason: string; retired: Record<string, string | null>; error: string | null; events: TraceEvent[]; names: Record<string, string> }

export async function maintain(own: DreamCase, background: Capture[], repeat: number, world: World): Promise<DreamRun> {
  const { core, read, store, now } = world
  const names = new Map<string, string>()
  const refs = new Map<string, BeliefRef>()

  const commit = async (kind: Kind, operation_id: string, mutations: Mutation[], sources?: PreparedSource[]): Promise<Commit> => {
    const actor = { kind, id: kind }
    const result = await core.commit({ operation_id, actor, causes: [], sources, mutations }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(`${operation_id} was ${result.status}`)
    return result.commit
  }
  const name = (ref: BeliefRef, own: string) => (names.set(ref.belief_id, own), refs.set(own, ref))
  // Commits written records as a Provider would, each citing its own line of the capture.
  async function admit({ id, location, version, beliefs }: Capture) {
    const bytes = new TextEncoder().encode(beliefs.map(({ claim, line = claim }) => `${line}\n`).join(""))
    const content_hash = `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`
    const source = { id: `source-${id}`, media_type: "text/plain", content_hash, captured_at: now().toISOString(), origin: { location, ...(version && { version }) }, coverage: "The complete file" }
    const { changes } = await commit(
      ActorKind.Provider,
      `admit-${id}`,
      beliefs.map(({ name: _, line: __, ...stated }, index) => ({
        type: MutationType.Create,
        draft: { ...stated, state: "active", confidence: "high", basis: { source_refs: [{ source_id: source.id, locator: `L${index + 1}` }], premise_refs: [], reason: "The line states it" } },
      })),
      [{ source, bytes }],
    )
    changes.forEach(({ after }, index) => name(after, beliefs[index]!.name))
  }

  for (const capture of [...background, ...own.captures]) await admit(capture)
  for (const { name: own_, premises, reason, ...stated } of own.inferences) {
    const basis = { source_refs: [], premise_refs: premises.map(premise => refs.get(premise)!), reason }
    const { changes } = await commit(ActorKind.Investigator, `infer-${own_}`, [{ type: MutationType.Create, draft: { ...stated, kind: "inferred", state: "active", confidence: "medium", basis } }])
    name(changes[0]!.after, own_)
  }
  for (const { record, by, reason } of own.withdrawn) {
    await commit(ActorKind.Dream, `withdraw-${record}`, [{ type: MutationType.Retire, target: refs.get(record)!, reason, replacement: { ref: refs.get(by)! } }])
  }
  await world.index()

  // A neutral ID, because it reaches the recorded invocation.
  const taskId = `task-${crypto.randomUUID()}`
  const { tokens: maxTokens, modelCalls: maxModelCalls, timeoutMs } = DEFAULT_SETTINGS.maintenanceLimits
  const dream = createDream({ read, lifecycle: core, gateway: world.generation(ActorKind.Dream) })
  let error: string | null = null
  const outcome = await runnerOf(world)
    .run({ taskId, causes: [], actor: { kind: ActorKind.Dream, id: ActorKind.Dream }, budget: { maxTokens, maxModelCalls, timeoutMs } }, context =>
      dream.maintain({ target: refs.get(own.target)!, trigger: own.trigger, recorded: null }, context),
    )
    .catch((failure: unknown) => ((error = String(failure)), null))

  const retired: DreamRun["retired"] = {}
  for (const ref of outcome?.retired ?? []) {
    const found = await core.get(ref)
    if (found.status !== ReadStatus.Ok) throw new Error(`${beliefKey(ref)} is lost`)
    const { replaced_by } = found.value.belief
    retired[names.get(ref.belief_id)!] = replaced_by ? (names.get(replaced_by.belief_id) ?? "new") : null
  }
  return { case: own.id, repeat, result: outcome?.result ?? null, reason: outcome?.reason ?? "", retired, error, events: await eventsOf(store, taskId), names: Object.fromEntries(names) }
}

// Compares what the run changed with what a person expects.
export function judge({ case: id, repeat, result, reason, retired, error }: DreamRun, expected: DreamExpectation) {
  const changedTooMuch = Object.keys(retired).filter(name => !(name in expected.retired))
  const missed = Object.keys(expected.retired).filter(name => !(name in retired))
  const isReplaced = expected.anyReplacement || Object.entries(expected.retired).every(([name, by]) => retired[name] === by)
  const passed = !error && result === expected.result && changedTooMuch.length + missed.length === 0 && isReplaced
  return { run: `${id} #${repeat + 1}`, passed, result, retired, changedTooMuch, missed, reason, error }
}
