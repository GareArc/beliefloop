// Cluster membership scenarios for comparing connected components with Louvain. Invented, sanitized facts. Each head has
// a text, for an evaluation with a real encoder, and a topic mix, for CONTROLLED vectors that make the unit tests
// deterministic. `relevant` is this evaluation's own judgment of what an investigation of the seed would want to see
// next; every other head is noise for that seed. The implementation never sees the labels.

export type ScenarioHead = {
  id: string
  capture: string
  text: string
  // Topic weights of the controlled vector.
  topics: Record<string, number>
  premises?: string[]
}

export type ClusterScenario = {
  name: string
  question: string
  heads: ScenarioHead[]
  seeds: { seed: string; relevant: string[] }[]
}

export const CLUSTER_SCENARIOS: ClusterScenario[] = [
  {
    name: "cross-source",
    question: "Related facts from independent captures with no explicit link",
    heads: [
      { id: "C1-A", capture: "S-A", text: 'Enterprise createPublication publishes a document with visibility "restricted" when the input gives none.', topics: { visibility: 1 } },
      { id: "C1-B", capture: "S-B", text: 'Enterprise bulk import publishes each imported document as "restricted" when it has no visibility.', topics: { visibility: 1 } },
      { id: "C1-C", capture: "S-C", text: 'Enterprise scheduled publishing falls back to visibility "restricted" for documents without one.', topics: { visibility: 1 } },
      { id: "C1-D", capture: "S-D", text: "Any signed-in member can create a workspace, and no approval is needed.", topics: { workspaces: 1 } },
      { id: "C1-E", capture: "S-E", text: "Invoices are generated on the first day of each month.", topics: { billing: 1 } },
    ],
    seeds: [{ seed: "C1-A", relevant: ["C1-B", "C1-C"] }],
  },
  {
    name: "weak-bridge",
    question: "Two dense groups joined by one premise link",
    heads: [
      { id: "C2-X1", capture: "S-X", text: "The search indexer rebuilds the full-text index every night.", topics: { indexing: 1 } },
      { id: "C2-X2", capture: "S-X", text: "The search indexer skips archived documents.", topics: { indexing: 1 } },
      { id: "C2-X3", capture: "S-X", text: "A search index rebuild locks the documents table while it runs.", topics: { indexing: 1 } },
      { id: "C2-X4", capture: "S-X", text: "The search indexer retries a failed batch three times.", topics: { indexing: 1 } },
      { id: "C2-Y1", capture: "S-Y", text: "Email notifications are sent in batches every 15 minutes.", topics: { notifications: 1 } },
      { id: "C2-Y2", capture: "S-Y", text: "Notification digests leave out muted channels.", topics: { notifications: 1 } },
      { id: "C2-Y3", capture: "S-Y", text: "Notification delivery retries with exponential backoff, using the same retry helper as the indexer.", topics: { notifications: 1 }, premises: ["C2-X4"] },
      { id: "C2-Y4", capture: "S-Y", text: "Members can turn off notification emails per workspace.", topics: { notifications: 1 } },
    ],
    seeds: [
      { seed: "C2-X1", relevant: ["C2-X2", "C2-X3", "C2-X4"] },
      { seed: "C2-Y1", relevant: ["C2-Y2", "C2-Y3", "C2-Y4"] },
    ],
  },
  {
    name: "multi-topic-capture",
    question: "Unrelated topics in one capture, each with a related fact elsewhere",
    heads: [
      { id: "C3-M1", capture: "S-M", text: 'Pull request 218 makes bulk import publish documents as "restricted" when they have no visibility.', topics: { visibility: 1 } },
      { id: "C3-M2", capture: "S-M", text: "Pull request 218 adds a test that imported documents without visibility become restricted.", topics: { visibility: 1 } },
      { id: "C3-M3", capture: "S-M", text: "Pull request 218 adds structured JSON logging to the import worker.", topics: { logging: 1 } },
      { id: "C3-M4", capture: "S-M", text: "Pull request 218 raises the import worker log level to debug.", topics: { logging: 1 } },
      { id: "C3-P", capture: "S-P", text: 'Enterprise createPublication defaults the visibility of a document to "restricted".', topics: { visibility: 1 } },
      { id: "C3-Q", capture: "S-Q", text: "The shared logging library writes one JSON line per event to standard output.", topics: { logging: 1 } },
    ],
    seeds: [
      { seed: "C3-M1", relevant: ["C3-M2", "C3-P"] },
      { seed: "C3-M3", relevant: ["C3-M4", "C3-Q"] },
    ],
  },
  {
    name: "misleading-similarity",
    question: "A fact that reads alike but concerns another system",
    heads: [
      { id: "C4-G", capture: "S-G", text: 'Enterprise createPublication defaults the visibility of a document to "restricted".', topics: { visibility: 1 } },
      { id: "C4-J", capture: "S-J", text: 'Enterprise bulk import publishes imported documents as "restricted" when they have no visibility.', topics: { visibility: 1 } },
      { id: "C4-H", capture: "S-H", text: 'The marketing site CMS defaults the visibility of new blog posts to "public".', topics: { visibility: 0.9, cms: 0.44 } },
      { id: "C4-I", capture: "S-I", text: "The marketing site CDN caches CMS pages for one hour.", topics: { cms: 1 } },
    ],
    seeds: [{ seed: "C4-G", relevant: ["C4-J"] }],
  },
]

// Controlled vectors: one fixed random direction per topic, mixed by weight, plus small seeded noise per head. Heads of
// one topic then have a cosine of about 0.95, heads of unrelated topics about 0.
export const CONTROLLED_DIMENSIONS = 64

export function controlledVector(head: ScenarioHead): number[] {
  const mixed = new Array<number>(CONTROLLED_DIMENSIONS).fill(0)
  for (const [topic, weight] of Object.entries(head.topics)) {
    const direction = unit(gaussian(seedOf(`topic:${topic}`)))
    direction.forEach((value, i) => (mixed[i]! += weight * value))
  }
  const noise = gaussian(seedOf(`head:${head.id}`))
  return unit(mixed.map((value, i) => value + 0.03 * noise[i]!))
}

function gaussian(seed: number): number[] {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (((t ^ (t >>> 14)) >>> 0) + 1) / 4294967297
  }
  return Array.from({ length: CONTROLLED_DIMENSIONS }, () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next()))
}

function unit(vector: number[]): number[] {
  const norm = Math.hypot(...vector)
  return vector.map(value => value / norm)
}

function seedOf(text: string): number {
  let hash = 2166136261
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return hash >>> 0
}
