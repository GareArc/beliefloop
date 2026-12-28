import {
  ActorKind,
  type Belief,
  type BeliefDraft,
  type BeliefRef,
  type Commit,
  type CommitFeed,
  type EmbeddingModel,
  type LifecycleManager,
  type Mutation,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  type ProjectionProgress,
  type ProjectionReadResult,
  ProjectionStatus,
  type SearchQuery,
  type VectorSpace,
} from "@beliefloop/contracts"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import { createMemory, type MemoryPorts, type SearchProjection } from "../../src/modules/memory"
import { as, draft, prepared } from "../contract/examples"
import { SimulatedEmbedding } from "../doubles/model"
import { createStoredCore } from "./canonical"
import { createMemoryDatabase, createMigratedDatabase } from "./support"

export const DIMENSIONS = 384

// SIMULATED encoders of two different spaces with the same dimension. They hash words, so they show storage, cutover and
// compatibility, not retrieval quality. The retrieval evaluation uses the real local model.
export const encoderA = () => new SimulatedEmbedding({ model: "word-hash-a", dimensions: DIMENSIONS })
export const encoderB = () => new SimulatedEmbedding({ model: "word-hash-b", dimensions: DIMENSIONS })

// Wraps an encoder. `failOn` makes every call that embeds a matching text fail as unavailable; `gate` holds every call
// until it is opened. `texts` records what was embedded.
export class ControlledEncoder implements EmbeddingModel {
  failOn: RegExp | null = null
  texts: string[] = []
  private gate: PromiseWithResolvers<void> | null = null

  constructor(private readonly inner: EmbeddingModel) {}

  get space(): VectorSpace {
    return this.inner.space
  }

  hold(): void {
    this.gate = Promise.withResolvers<void>()
  }

  open(): void {
    this.gate?.resolve()
    this.gate = null
  }

  async embed(texts: string[], scope: Parameters<EmbeddingModel["embed"]>[1]) {
    await this.gate?.promise
    if (this.failOn && texts.some(text => this.failOn!.test(text))) {
      throw new OperationError(OperationErrorCode.Unavailable, "The simulated encoder is down")
    }
    this.texts.push(...texts)
    return this.inner.embed(texts, scope)
  }
}

type MemoryOptions = Partial<Pick<MemoryPorts, "encoder" | "priorEncoders" | "pageSize" | "capabilities" | "clock">>

// A Core database and a Memory database of their own, as the application has them: canonical stores on the first, the
// projection store on the second. `database` and `url` are the Core database's.
export async function arrangeMemory(options: MemoryOptions = {}) {
  const migrated = await createMigratedDatabase()
  const memoryDatabase = await createMemoryDatabase()
  const core = createStoredCore(migrated.database)
  const store = createProjectionStore(memoryDatabase.database)
  const compose = (ports: MemoryOptions = {}) => createMemory({ canonical: core, store, encoder: encoderA(), ...options, ...ports })
  return {
    ...migrated,
    memoryDatabase,
    core,
    store,
    memory: compose(),
    compose,
    async drop() {
      await Promise.all([migrated.drop(), memoryDatabase.drop()])
    },
  }
}

const PROVIDER = as(ActorKind.Provider)

// Admits one capture and its drafts through the real Lifecycle as a Provider.
export async function admit(core: LifecycleManager, operationId: string, capture: PreparedSource, drafts: BeliefDraft[]) {
  return commit(core, operationId, ActorKind.Provider, drafts.map(created => ({ type: MutationType.Create, draft: created })), [capture])
}

export async function commit(
  core: LifecycleManager,
  operationId: string,
  kind: ActorKind,
  mutations: Mutation[],
  sources: PreparedSource[] = [],
): Promise<Commit> {
  const context = kind === ActorKind.Provider ? PROVIDER : as(kind)
  const result = await core.commit({ operation_id: operationId, ...context, causes: [], sources, mutations }, context)
  if (result.status !== MutationStatus.Committed) throw new Error(`${operationId} was ${result.status}: ${JSON.stringify(result)}`)
  return result.commit
}

// One capture with one Observed Belief that cites all of it.
export async function observe(core: LifecycleManager, id: string, fields: Partial<BeliefDraft>): Promise<BeliefRef> {
  const capture = prepared(`S-${id}`, `${fields.claim ?? id}\n`)
  const basis = { source_refs: [{ source_id: capture.source.id }], premise_refs: [], reason: "Read from the capture" }
  const neutral = { aspect: "Behavior", scope: `Fixture ${id}` }
  const { changes } = await admit(core, `op-${id}`, capture, [draft({ basis, ...neutral, ...fields })])
  return changes[0]!.belief
}

// Many small commits, each with one Belief, until the Space reaches `watermark`.
export async function commitUntil(core: LifecycleManager & { snapshot(): Promise<{ watermark: number }> }, watermark: number) {
  for (let next = (await core.snapshot()).watermark + 1; next <= watermark; next++) {
    await observe(core, `filler-${next}`, { subject: `Filler ${next}`, claim: `Filler claim number ${next}` })
  }
}

// SIMULATED second projection for the lag and fusion tests. Ranks Beliefs by shared words over the commits up to `held`.
// `unavailable` makes it unable to answer, `extra` adds hits that no canonical record has.
export class LaggingProjection implements SearchProjection {
  readonly name = "simulated.lagging"
  held: number | null = null
  unavailable = false
  extra: BeliefRef[] = []

  constructor(private readonly feed: Pick<CommitFeed, "read">) {}

  async progress(): Promise<ProjectionProgress> {
    if (this.unavailable) throw new OperationError(OperationErrorCode.Unavailable, "The simulated index is down")
    return { projection: this.name, checkpoint: (await this.indexed()).checkpoint, status: ProjectionStatus.Ready }
  }

  async search(query: SearchQuery): Promise<ProjectionReadResult> {
    const progress = await this.progress()
    const wanted = words(query.text)
    const { beliefs } = await this.indexed()
    const hits = beliefs
      .filter(belief => query.include_retired || belief.state !== "retired")
      .map(belief => ({ ref: { belief_id: belief.id }, score: overlap(wanted, words(belief.claim)) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || a.ref.belief_id.localeCompare(b.ref.belief_id))
      .map(({ ref }) => ref)
    return {
      ...progress,
      coverage: `Simulated: Beliefs through commit ${progress.checkpoint}`,
      limitations: ["Simulated word overlap"],
      hits: [...hits, ...this.extra].slice(0, query.limit),
    }
  }

  private async indexed() {
    const entries = await this.feed.read({ after: 0, limit: this.held ?? Number.MAX_SAFE_INTEGER })
    const beliefs = new Map<string, Belief>()
    for (const belief of entries.flatMap(entry => entry.beliefs)) beliefs.set(belief.id, belief)
    return { checkpoint: entries.at(-1)?.commit.watermark ?? 0, beliefs: [...beliefs.values()] }
  }
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter(word => b.has(word)).length
