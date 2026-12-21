// Compares the two cluster membership methods, connected components and Louvain, on the scenarios of
// evals/clusters/scenarios.ts and on synthetic graphs of growing size. Needs no database: the heads are served by an
// in-memory graph in the shape the projection store returns. `--encoder controlled` uses the controlled topic vectors,
// `--encoder local` embeds the scenario texts with the configured embedding profile (the local CPU model by default),
// `--encoder both` is the default. `--floor`, `--neighbors` override the Louvain settings. Prints one JSON line per
// measurement. The joint evaluation on a real corpus calls `memory.clusters.refresh({ method })` on the application.
import { heapSize } from "bun:jsc"
import type { BeliefRef } from "../contracts"
import { CLUSTER_SCENARIOS, type ClusterScenario, controlledVector } from "../evals/clusters/scenarios"
import { louvainCommunities } from "../src/infrastructure/graph/louvain"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import {
  ClusterMethod,
  type ClusterRefresh,
  communities,
  components,
  createClusters,
  type IndexedDocument,
  LOUVAIN_DEFAULTS,
  type Membership,
} from "../src/modules/memory"

const arg = (name: string) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const encoders = (arg("encoder") ?? "both") === "both" ? ["controlled", "local"] : [arg("encoder")!]
const louvain = {
  ...(arg("floor") && { floor: Number(arg("floor")) }),
  ...(arg("neighbors") && { neighbors: Number(arg("neighbors")) }),
}
const LIMIT = 10
const REPEAT = 5
const out = (event: string, fields: object) => console.log(JSON.stringify({ event, ...fields }))
const ref = (id: string): BeliefRef => ({ belief_id: id, revision: 1 })
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
const round = (value: number) => Math.round(value * 1000) / 1000

function storeOf(beliefs: IndexedDocument[]) {
  const index = { id: "eval", space: undefined as never, checkpoint: 1, active: true }
  // Serves the same heads with and without vectors, as the projection store does.
  return { graph: (async () => ({ index, beliefs })) as never }
}

const methods: { name: ClusterMethod; refresh: ClusterRefresh }[] = [
  { name: ClusterMethod.Components, refresh: { method: ClusterMethod.Components } },
  { name: ClusterMethod.Louvain, refresh: { method: ClusterMethod.Louvain, louvain } },
]

async function vectorsOf(encoder: string, scenario: ClusterScenario, embed: (texts: string[]) => Promise<number[][]>) {
  if (encoder === "controlled") return scenario.heads.map(controlledVector)
  return embed(scenario.heads.map(head => head.text))
}

const config = parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text())
const models = encoders.includes("local") ? createModels(config, process.env) : null
const embed = async (texts: string[]) => (await models!.embedding.embed(texts, { outsideRun: true })).vectors
const totals = new Map<string, { useful: number; crossSource: number; noise: number; missed: number; relevant: number }>()

for (const encoder of encoders) {
  out("settings", { encoder, limit: LIMIT, louvain: { ...LOUVAIN_DEFAULTS, ...louvain }, ...(models && encoder === "local" && { space: models.embedding.space }) })
  for (const scenario of CLUSTER_SCENARIOS) {
    const vectors = await vectorsOf(encoder, scenario, embed)
    const beliefs: IndexedDocument[] = scenario.heads.map((head, i) => ({
      ref: ref(head.id),
      state: "held",
      text: head.text,
      premises: (head.premises ?? []).map(ref),
      sources: [head.capture],
      vector: vectors[i]!,
    }))
    const captureOf = new Map(scenario.heads.map(head => [head.id, head.capture]))
    for (const { seed } of scenario.seeds) {
      const i = scenario.heads.findIndex(head => head.id === seed)
      const unit = (v: number[]) => v.map(x => x / Math.hypot(...v))
      const similarities = Object.fromEntries(
        scenario.heads
          .map((head, j) => [head.id, round(unit(vectors[i]!).reduce((sum, x, k) => sum + x * unit(vectors[j]!)[k]!, 0))] as const)
          .filter(([id]) => id !== seed),
      )
      out("similarity", { encoder, scenario: scenario.name, seed, cosine: similarities })
    }
    for (const method of methods) {
      const clusters = createClusters(storeOf(beliefs), louvainCommunities)
      const refreshMs: number[] = []
      for (let run = 0; run < REPEAT; run++) {
        const started = performance.now()
        await clusters.refresh(method.refresh)
        refreshMs.push(performance.now() - started)
      }
      for (const { seed, relevant } of scenario.seeds) {
        const latencies: number[] = []
        let hits: BeliefRef[] = []
        for (let run = 0; run < REPEAT; run++) {
          const started = performance.now()
          hits = (await clusters.invoke({ ref: ref(seed), limit: LIMIT })).hits
          latencies.push(performance.now() - started)
        }
        const ids = hits.map(hit => hit.belief_id)
        const useful = ids.filter(id => relevant.includes(id))
        const crossSource = useful.filter(id => captureOf.get(id) !== captureOf.get(seed))
        const noise = ids.filter(id => !relevant.includes(id))
        const missed = relevant.filter(id => !ids.includes(id))
        const key = `${encoder}/${method.name}`
        const total = totals.get(key) ?? { useful: 0, crossSource: 0, noise: 0, missed: 0, relevant: 0 }
        totals.set(key, {
          useful: total.useful + useful.length,
          crossSource: total.crossSource + crossSource.length,
          noise: total.noise + noise.length,
          missed: total.missed + missed.length,
          relevant: total.relevant + relevant.length,
        })
        out("expansion", {
          encoder,
          method: method.name,
          scenario: scenario.name,
          seed,
          hits: ids,
          useful,
          crossSource,
          noise,
          missed,
          refreshMs: round(median(refreshMs)),
          expansionMs: round(median(latencies)),
        })
      }
    }
  }
}
for (const [key, total] of totals) out("total", { key, ...total })

// Refresh cost on synthetic graphs: captures of 8 heads over two topics, a premise link for every tenth head, and
// random 384-dimensional vectors near one of 20 topics. Memory is the retained size of the membership.
function synthetic(count: number): IndexedDocument[] {
  let state = 7
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state / 4294967296
  }
  const topics = Array.from({ length: 20 }, () => Array.from({ length: 384 }, () => random() - 0.5))
  return Array.from({ length: count }, (_, i) => {
    const topic = topics[(Math.floor(i / 4) * 7) % 20]!
    return {
      ref: ref(`H-${String(i).padStart(6, "0")}`),
      state: "held",
      text: "",
      premises: i % 10 === 9 ? [ref(`H-${String(Math.floor(random() * i)).padStart(6, "0")}`)] : [],
      sources: [`S-${Math.floor(i / 8)}`],
      vector: topic.map(value => value + (random() - 0.5) * 0.3),
    }
  })
}

const entries = (membership: Membership) =>
  membership.clusterOf.size +
  [...membership.members.values()].reduce((sum, members) => sum + members.length, 0) +
  [...(membership.ties?.values() ?? [])].reduce((sum, ties) => sum + ties.size, 0)

for (const count of [200, 1_000, 2_000, 2_001]) {
  const beliefs = synthetic(count)
  for (const method of methods) {
    Bun.gc(true)
    const heapBefore = heapSize()
    const started = performance.now()
    const membership =
      method.name === ClusterMethod.Louvain
        ? communities(beliefs, louvainCommunities, { ...LOUVAIN_DEFAULTS, ...louvain })
        : components(beliefs)
    const ms = performance.now() - started
    Bun.gc(true)
    const retainedKb = Math.round((heapSize() - heapBefore) / 1024)
    const sizes = [...membership.members.values()].map(members => members.length)
    out("scale", {
      method: method.name,
      heads: count,
      refreshMs: Math.round(ms),
      entries: entries(membership),
      retainedKb,
      clusters: sizes.length,
      largest: Math.max(...sizes),
      notes: membership.notes ?? [],
    })
  }
}
await models?.close()
