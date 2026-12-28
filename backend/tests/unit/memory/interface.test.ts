import { expect, test } from "bun:test"
import {
  ActorKind,
  type BeliefRef,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  type ProjectionReadResult,
  type SearchQuery,
} from "@beliefloop/contracts"
import { createCognitiveInterface, type DisclosedProjection, type SearchProjection } from "../../../src/modules/memory"
import { as, batch, draft, prepared } from "../../contract/examples"
import { SimulatedCore } from "../../doubles/cognitive-core"

const OUTSIDE = { outsideRun: true } as const

async function arrange(count = 2) {
  const core = new SimulatedCore()
  const capture = prepared("S-1", "text\n")
  const basis = { source_refs: [{ source_id: "S-1" }], premise_refs: [], reason: "Read" }
  const result = await core.commit(
    batch({ sources: [capture], mutations: Array.from({ length: count }, (_, index) => ({ type: "create" as const, draft: draft({ subject: `S${index}`, basis }) })) }),
    as(ActorKind.Provider),
  )
  if (result.status !== MutationStatus.Committed) throw new Error(result.status)
  return { core, refs: result.commit.changes.map(change => change.belief) }
}

// SIMULATED projection that answers what it is told.
function fixed(name: string, hits: BeliefRef[], checkpoint = 1, fail?: OperationErrorCode): SearchProjection {
  return {
    name,
    progress: async () => ({ projection: name, checkpoint, status: "ready" }),
    async search(query: SearchQuery): Promise<ProjectionReadResult> {
      if (fail) throw new OperationError(fail, "down")
      return { projection: name, checkpoint, status: "ready", coverage: "All", limitations: [], hits: hits.slice(0, query.limit) }
    },
  }
}

const disclosed = (checkpoint: number): DisclosedProjection => ({
  name: "clusters",
  progress: async () => ({ projection: "clusters", checkpoint, status: "ready" }),
  describe: async () => ({ projection: "clusters", checkpoint, status: "ready", coverage: "Labels", limitations: [], hits: [] }),
})

test("search fuses the answers, keeps each answer whole and cuts the fused hits to the limit", async () => {
  const { core, refs } = await arrange(3)
  const read = createCognitiveInterface({
    canonical: core,
    projections: [fixed("a", [refs[0]!, refs[1]!], 5), fixed("b", [refs[1]!, refs[2]!], 4)],
    disclosed: [disclosed(2)],
  })
  const result = await read.search({ text: "anything", limit: 2 }, OUTSIDE)
  expect(result.hits).toEqual([refs[1]!, refs[0]!])
  expect(result.contributions.map(({ projection, hits }) => [projection, hits.length])).toEqual([
    ["a", 2],
    ["b", 2],
    ["clusters", 0],
  ])
  expect(result.contributions[2]!.limitations).toEqual(["clusters is at commit 2, behind the searched index at 5."])
})

test("a projection that cannot answer is unavailable in its own answer; caller errors still reject", async () => {
  const { core, refs } = await arrange()
  const read = createCognitiveInterface({
    canonical: core,
    projections: [fixed("a", [refs[0]!]), fixed("b", [], 1, OperationErrorCode.Unavailable)],
  })
  const result = await read.search({ text: "anything" }, OUTSIDE)
  expect(result.hits).toEqual([refs[0]!])
  expect(result.contributions[1]).toEqual({
    projection: "b",
    checkpoint: 0,
    status: "not_ready",
    coverage: "Nothing",
    limitations: ["It could not answer (unavailable)."],
    hits: [],
  })
  for (const code of [OperationErrorCode.Cancelled, OperationErrorCode.InvalidInput]) {
    const failing = createCognitiveInterface({ canonical: core, projections: [fixed("c", [], 1, code)] })
    expect((await failing.search({ text: "x" }, OUTSIDE).catch(error => error)).code).toBe(code)
  }
  expect((await read.search({ text: " ", limit: 51 }, OUTSIDE).catch(error => error)).code).toBe(OperationErrorCode.InvalidInput)
})

test("the wait returns at once when every search projection has the watermark, never waits for a disclosed one, and stops at its deadline", async () => {
  const { core } = await arrange()
  const read = createCognitiveInterface({ canonical: core, projections: [fixed("a", [], 5)], disclosed: [disclosed(1)] })
  const started = performance.now()
  expect(await read.waitFor(5, 10_000)).toEqual([
    { projection: "a", checkpoint: 5, status: "ready" },
    { projection: "clusters", checkpoint: 1, status: "ready" },
  ])
  expect(performance.now() - started).toBeLessThan(500)
  const late = performance.now()
  expect((await read.waitFor(6, 120))[0]!.checkpoint).toBe(5)
  expect(performance.now() - late).toBeGreaterThanOrEqual(110)
  const stop = new AbortController()
  stop.abort(new OperationError(OperationErrorCode.Cancelled, "stopped"))
  expect((await read.waitFor(6, 1_000, stop.signal).catch(error => error)).code).toBe(OperationErrorCode.Cancelled)
})
