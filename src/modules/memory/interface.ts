import { z } from "zod"
import {
  beliefKey,
  type BeliefRef,
  BeliefState,
  type CallScope,
  type CanonicalReader,
  type CapabilityDescriptor,
  type CognitiveRead,
  type JsonValue,
  OperationError,
  OperationErrorCode,
  type ProjectionMonitor,
  type ProjectionProgress,
  type ProjectionReadResult,
  ProjectionStatus,
  ReadStatus,
  SearchQuery,
  type SearchResult,
  type Watermark,
} from "../../../contracts"
import { type Clock, pause, systemClock } from "../../shared/clock"
import { fuseRanks, inOrder } from "./fusion"
import type { DisclosedProjection, SearchProjection } from "./ports"

const POLL_MS = 25

export type Capability = {
  descriptor: CapabilityDescriptor
  invoke(input: JsonValue, scope: CallScope): Promise<ProjectionReadResult>
}

export type CognitiveInterfacePorts = {
  canonical: CanonicalReader
  // Search queries all of them and waits for all of them.
  projections: SearchProjection[]
  // Search reports their progress beside its hits, but nobody waits for them.
  disclosed?: DisclosedProjection[]
  capabilities?: Capability[]
  clock?: Clock
}

// The one Cognitive Interface. Exact reads go to M1. Search asks every projection, keeps each answer as it came, fuses
// the hits by rank and resolves every fused hit to its canonical revision before it returns it.
export function createCognitiveInterface(ports: CognitiveInterfacePorts): CognitiveRead & ProjectionMonitor {
  const { canonical, projections, disclosed = [], capabilities = [], clock = systemClock } = ports

  async function progressOf(projection: { name: string; progress(): Promise<ProjectionProgress> }) {
    try {
      return await projection.progress()
    } catch (error) {
      if (!answerable(error)) throw error
      return { projection: projection.name, checkpoint: 0, status: ProjectionStatus.NotReady }
    }
  }

  // Checks each hit against M1. A hit without a canonical revision is rejected, and so is one whose head is retired when
  // the caller did not ask for retired Beliefs. The answer that named it says so in its limitations.
  async function resolve(hits: BeliefRef[], includeRetired: boolean, limit = Infinity) {
    const kept: BeliefRef[] = []
    const notes = new Map<string, string>()
    for (const hit of hits) {
      if (kept.length >= limit) break
      const found = await canonical.get(hit)
      const key = beliefKey(hit)
      if (found.status === ReadStatus.NotFound) {
        notes.set(key, `Rejected ${key}: no canonical revision exists.`)
        continue
      }
      const { head } = found.value
      if (head.revision !== hit.revision) {
        const current = await canonical.get(head)
        const retired = current.status === ReadStatus.Ok && current.value.belief.state === BeliefState.Retired
        if (retired && !includeRetired) {
          notes.set(key, `Dropped ${key}: its current head ${beliefKey(head)} is retired.`)
          continue
        }
        notes.set(key, `${key} is not the current head (${beliefKey(head)}).`)
      }
      kept.push(hit)
    }
    return { kept, notes }
  }

  const annotate = (result: ProjectionReadResult, notes: Map<string, string>): ProjectionReadResult => {
    const mine = result.hits.flatMap(hit => notes.get(beliefKey(hit)) ?? [])
    return mine.length > 0 ? { ...result, limitations: [...result.limitations, ...mine] } : result
  }

  return {
    get: ref => canonical.get(ref),
    readSource: (ref, options) => canonical.readSource(ref, options),

    async search(input, scope): Promise<SearchResult> {
      const query = parseInput(SearchQuery, input)
      const answers = await Promise.all(
        projections.map(projection =>
          projection.search(query, scope).catch(async error => failed(projection.name, error)),
        ),
      )
      const fused = fuseRanks(answers.map(answer => inOrder(answer.hits))).map(({ ref }) => ref)
      const { kept: hits, notes } = await resolve(fused, query.include_retired, query.limit)
      const core = Math.max(0, ...answers.map(answer => answer.checkpoint))
      const disclosures = await Promise.all(
        disclosed.map(async projection => {
          const result = await projection.describe(hits).catch(async error => failed(projection.name, error))
          if (result.checkpoint >= core || result.status === ProjectionStatus.NotReady) return result
          const lag = `${projection.name} is at commit ${result.checkpoint}, behind the searched index at ${core}.`
          return { ...result, limitations: [...result.limitations, lag] }
        }),
      )
      return { hits, contributions: [...answers.map(answer => annotate(answer, notes)), ...disclosures] }
    },

    async listCapabilities() {
      return capabilities.map(({ descriptor }) => descriptor)
    },

    async invoke(name, input, scope) {
      const capability = capabilities.find(({ descriptor }) => descriptor.name === name)
      if (!capability) throw new OperationError(OperationErrorCode.UnsupportedCapability, `There is no capability ${name}`)
      const result = await capability.invoke(input, scope).catch(async error => failed(name, error))
      const includeRetired = typeof input === "object" && input !== null && "include_retired" in input && input.include_retired === true
      const { kept, notes } = await resolve(result.hits, includeRetired)
      // Notes name every hit the capability gave, also one that was rejected and is no longer among the hits.
      return { ...annotate(result, notes), hits: kept }
    },

    // Waits for the search projections only. A disclosed projection is reported as it was, but never waited for.
    async waitFor(watermark: Watermark, timeoutMs: number, signal?: AbortSignal): Promise<ProjectionProgress[]> {
      const deadline = clock.now().getTime() + timeoutMs
      const stop = signal ?? new AbortController().signal
      for (;;) {
        stop.throwIfAborted()
        const seen = await Promise.all(projections.map(progressOf))
        const reached = seen.every(({ status, checkpoint }) => status !== ProjectionStatus.NotReady && checkpoint >= watermark)
        const left = deadline - clock.now().getTime()
        if (reached || left <= 0) return [...seen, ...(await Promise.all(disclosed.map(progressOf)))]
        await pause(clock, Math.min(POLL_MS, left), stop)
      }
    },
  }
}

// An outage or failure of one projection makes its answer unavailable. It does not fail the whole search.
function failed(projection: string, error: unknown): ProjectionReadResult {
  if (!answerable(error)) throw error
  return {
    projection,
    checkpoint: 0,
    status: ProjectionStatus.NotReady,
    coverage: "Nothing",
    limitations: [`It could not answer (${(error as OperationError).code}).`],
    hits: [],
  }
}

// A projection that cannot answer makes its own answer unavailable. A cancelled read, invalid input or an unsupported
// capability is the caller's and rejects.
const UNANSWERED: ReadonlySet<OperationErrorCode> = new Set([
  OperationErrorCode.Unavailable,
  OperationErrorCode.Timeout,
  OperationErrorCode.Misconfigured,
  OperationErrorCode.MalformedOutput,
])
const answerable = (error: unknown) => error instanceof OperationError && UNANSWERED.has(error.code)

function parseInput<T>(schema: z.ZodType<T, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new OperationError(OperationErrorCode.InvalidInput, z.prettifyError(parsed.error))
  return parsed.data
}
