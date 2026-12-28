import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  type CognitiveWorkUnit,
  type Judgment,
  MutationType,
  OperationErrorCode,
  type RunAllowance,
  SearchResult,
  SeedStatus,
} from "@beliefloop/contracts"
import { createCognitiveInterface } from "../../src/modules/memory"
import { createTraceRecorder, traceReads } from "../../src/modules/trace"
import { createMemoryTraceStore } from "../contract/memory-trace-store"
import { arrangeMemory, commit, LaggingProjection, observe } from "./memory-support"

setDefaultTimeout(60_000)

const OUTSIDE = { outsideRun: true } as const
let arranged: Awaited<ReturnType<typeof arrangeMemory>> | undefined
afterEach(async () => {
  await arranged?.drop()
  arranged = undefined
})

type Native = {
  channels: { neighbors: { hits: { ref: string; via: string; relation: string }[] } }
  fused: { ref: string; ranks: Record<string, number | null> }[]
}

// An invented chain: an Observed premise, worded unlike the query, and an inference that rests on it.
async function arrangeChain() {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  const premise = await observe(core, "retention", { subject: "Archive bucket", aspect: "Retention", claim: "Objects are deleted after 30 days" })
  const created = await commit(core, "inference", ActorKind.Investigator, [
    {
      type: MutationType.Create,
      draft: {
        subject: "Nightly export",
        aspect: "Dependency",
        claim: "The nightly export can only replay the last month",
        scope: "Fixture chain only",
        kind: "inferred",
        confidence: "medium",
        basis: { source_refs: [], premise_refs: [premise], reason: "The export reads from the archive bucket" },
      },
    },
  ])
  const inference = created.changes[0]!.belief
  const misleading = await observe(core, "misleading", {
    subject: "Nightly report",
    aspect: "Schedule",
    claim: "The nightly report replays the last week of exports",
    scope: "Reporting dashboard only",
  })
  await memory.sync.catchUp()
  return { core, memory, premise, inference, misleading }
}

test("an indirect premise worded unlike the query is reached through the basis of a lexical hit, in both directions", async () => {
  const { memory, premise, inference } = await arrangeChain()
  const result = SearchResult.parse(await memory.read.search({ text: "nightly export replay" }, OUTSIDE))
  expect(result.hits.map(beliefKey)).toContain(beliefKey(premise))
  const native = result.contributions[0]!.native_context as Native
  expect(native.channels.neighbors.hits).toContainEqual({
    ref: beliefKey(premise),
    via: beliefKey(inference),
    relation: "cites",
    rank: expect.any(Number),
  } as never)

  const reverse = await memory.read.search({ text: "Objects are deleted after 30 days" }, OUTSIDE)
  const reverseNative = reverse.contributions[0]!.native_context as Native
  expect(reverseNative.channels.neighbors.hits.find(hit => hit.ref === beliefKey(inference))?.relation).toBe("cited_by")

  const neighbors = await memory.read.invoke("memory.neighbors", { ref: inference }, OUTSIDE)
  expect(neighbors).toMatchObject({ projection: "memory.hybrid", hits: [premise] })
})

test("a misleading neighbor is only a candidate: a judgment cannot adopt it until a read opened it", async () => {
  const { memory, inference, misleading } = await arrangeChain()
  const store = createMemoryTraceStore()
  const run = { runId: "run-1", taskId: "task-1", actor: { kind: ActorKind.Investigator, id: "investigator" } }
  const allowance: RunAllowance = { remaining: () => ({ tokens: 0, modelCalls: 0 }), startCall: () => false, recordUsage() {} }
  const recorder = createTraceRecorder({ store }, run)
  const traced = traceReads(memory.read, { trace: recorder, signal: new AbortController().signal, allowance })

  const searched = await traced.search({ text: "nightly export replays the last week" })
  expect(searched.result.hits.map(beliefKey)).toContain(beliefKey(misleading))
  const unit: CognitiveWorkUnit = { seeds: [inference], minWatermark: 0 }
  const adopting = (reads: { runId: string; sequence: number }[]): Judgment => ({
    results: [
      {
        seed: inference,
        status: SeedStatus.Covered,
        outputs: [],
        basis: { source_refs: [], premise_refs: [misleading], reason: "Looks similar" },
        reads,
      },
    ],
  })
  const rejected = await recorder.recordJudgment(unit, adopting([searched.trace])).catch(error => error)
  expect(rejected.code).toBe(OperationErrorCode.InvalidInput)
  expect(rejected.message).toContain(`names ${beliefKey(misleading)}, which none of its reads opened`)

  // Reading it shows its own scope, so a role can see it is about another subject.
  const opened = await traced.get(misleading)
  expect(opened.result).toMatchObject({ status: "ok", value: { scope: "Reporting dashboard only" } })
})

test("duplicate exact references from two projections merge into one hit, each answer keeping its own rank", async () => {
  const { core, memory, inference, misleading } = await arrangeChain()
  const lagging = new LaggingProjection(core)
  const combined = createCognitiveInterface({ canonical: core, projections: [memory.hybrid.projection, lagging] })
  const result = SearchResult.parse(await combined.search({ text: "nightly export replay last" }, OUTSIDE))
  const [hybrid, simulated] = result.contributions
  for (const ref of [inference, misleading]) {
    expect(result.hits.filter(hit => beliefKey(hit) === beliefKey(ref))).toHaveLength(1)
    expect(hybrid!.hits.map(beliefKey)).toContain(beliefKey(ref))
    expect(simulated!.hits.map(beliefKey)).toContain(beliefKey(ref))
  }
  expect(new Set(result.hits.map(beliefKey)).size).toBe(result.hits.length)
})

test("hits that no canonical Belief backs are rejected and named in the answer that gave them", async () => {
  const { core, memory, premise } = await arrangeChain()
  const lagging = new LaggingProjection(core)
  const fabricated: BeliefRef = { belief_id: "B-fabricated" }
  // An ID that only begins like a real one is another Belief.
  const alike: BeliefRef = { belief_id: `${premise.belief_id}-2` }
  lagging.extra = [fabricated, alike]
  const combined = createCognitiveInterface({ canonical: core, projections: [memory.hybrid.projection, lagging] })
  const result = SearchResult.parse(await combined.search({ text: "Objects deleted" }, OUTSIDE))
  expect(result.hits.map(beliefKey)).not.toContain("B-fabricated")
  expect(result.hits.map(beliefKey)).not.toContain(beliefKey(alike))
  expect(result.contributions[1]!.hits).toEqual(expect.arrayContaining([fabricated, alike]))
  expect(result.contributions[1]!.limitations).toEqual(
    expect.arrayContaining(["Rejected B-fabricated: no canonical Belief exists.", `Rejected ${beliefKey(alike)}: no canonical Belief exists.`]),
  )
})

test("native capabilities are listed, validated and bounded; an unknown one is unsupported", async () => {
  const { memory, premise, inference, misleading } = await arrangeChain()
  expect((await memory.read.listCapabilities()).map(({ name }) => name)).toEqual([
    "memory.semantic_search",
    "memory.lexical_search",
    "memory.neighbors",
    "memory.cluster",
  ])
  expect((await memory.read.invoke("memory.cluster", { ref: premise }, OUTSIDE)).status).toBe("not_ready")
  await memory.clusters.refresh()
  const cluster = await memory.read.invoke("memory.cluster", { ref: premise }, OUTSIDE)
  expect(cluster).toMatchObject({ projection: "memory.cluster", checkpoint: 3, status: "ready", hits: [inference] })
  expect(cluster.hits).not.toContainEqual(misleading)
  expect((await memory.read.invoke("memory.neighbors", { ref: "B-1" }, OUTSIDE).catch(error => error)).code).toBe(
    OperationErrorCode.InvalidInput,
  )
  expect((await memory.read.invoke("memory.everything", {}, OUTSIDE).catch(error => error)).code).toBe(
    OperationErrorCode.UnsupportedCapability,
  )
})
