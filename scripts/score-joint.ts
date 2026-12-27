// Scores one directory of `bun run eval:joint` against relevance labels that were written before any retrieval ran.
//
//   bun run score:joint --out <dir> [--labels <relevance.json>]
//
// The labels are those beside the corpus for the seeds of the run, unless --labels names a file. Like eval:joint, it
// refuses a run that holds what Gate 3 reserves.
// Prints Markdown. Only this file reads labels: they never reach a prompt, a Belief or a query.
import { dirname } from "node:path"
import { parseArgs } from "node:util"
import { FULL_REPLAY_OPTION, FULL_REPLAY_WARNING, refuseReserved } from "./joint-corpus"

type Labels = { topic: string; direct: string[]; useful: string[]; scoped: string[]; misleading: string[] }
type Head = { ref: string; fixture: string; claim: string }
type Call = { seed: string; query: string; method: string; limit: number | null; ms: number; status: string; checkpoint: number; hits: string[] }
type Expansion = { seed: string; ms: number; status: string; checkpoint: number; limitations: string[]; hits: string[] }

const { values } = parseArgs({ options: { out: { type: "string" }, labels: { type: "string" }, [FULL_REPLAY_OPTION]: { type: "boolean", default: false } } })
if (!values.out) throw new Error("--out <dir> is required")
const isFull = values[FULL_REPLAY_OPTION] === true
if (isFull) console.error(FULL_REPLAY_WARNING)
const read = async <T>(path: string) => (await Bun.file(path).json()) as T
const run = await read<{ corpus: string; seed: string; without: string[] }>(`${values.out}/run.json`)
const whole = (await read<{ heads: Head[] }>(run.corpus)).heads
const heads = whole.filter(({ fixture }) => !run.without.includes(fixture))
refuseReserved({ captures: heads }, run.seed, isFull)
const written = (await read<{ seeds: Record<string, Labels> }>(values.labels ?? `${dirname(run.corpus)}/relevance-${run.seed}.json`)).seeds
const { calls } = await read<{ calls: Call[] }>(`${values.out}/queries.json`)

const fixtureOf = new Map(heads.map(({ ref, fixture }) => [ref, fixture]))
const known = new Set(whole.map(({ ref }) => ref))
// A label about a fixture that the replay left out does not count.
const kept = (refs: string[]) =>
  refs.filter(ref => {
    if (!known.has(ref)) throw new Error(`${ref} is labelled but not in the corpus`)
    return fixtureOf.has(ref)
  })
const labels = Object.fromEntries(
  Object.entries(written).map(([seed, { topic, direct, useful, scoped, misleading }]): [string, Labels] => [
    seed,
    { topic, direct: kept(direct), useful: kept(useful), scoped: kept(scoped), misleading: kept(misleading) },
  ]),
)
const candidates = heads.filter(({ fixture }) => fixture === run.seed).map(({ ref }) => ref)
for (const seed of candidates) if (!labels[seed]) throw new Error(`${seed} has no labels`)
const relevantTo = (seed: string) => new Set([...labels[seed]!.direct, ...labels[seed]!.useful, ...labels[seed]!.scoped])
// Recall means nothing for a seed without a relevant reference, so it is left out and counted below.
const seeds = candidates.filter(seed => relevantTo(seed).size > 0)
const short = (ref: string) => ref.slice(0, 10)
const mean = (numbers: number[]) => (numbers.length === 0 ? NaN : numbers.reduce((sum, value) => sum + value, 0) / numbers.length)
const quantile = (numbers: number[], q: number) => [...numbers].sort((a, b) => a - b)[Math.min(numbers.length - 1, Math.floor(q * numbers.length))] ?? NaN
const fixed = (value: number, digits = 2) => (Number.isNaN(value) ? "–" : value.toFixed(digits))
const table = (header: string[], rows: (string | number)[][]) =>
  [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n")

const byKey = new Map(calls.map(call => [`${call.seed}|${call.query}|${call.method}|${call.limit}`, call]))
const callOf = (seed: string, query: string, method: string, limit: number | null) => byKey.get(`${seed}|${query}|${method}|${limit}`)!

// Three views of "the first k". `raw` is what a caller gets. `excluded` drops the seed from the same call, so it can
// hold k-1. `matched` asks for k+1, drops the seed and keeps k, so every method offers the same number of candidates.
// Asking for one more also widens the candidate pool of fusion by two.
const VIEWS = {
  raw: (seed: string, query: string, method: string, k: number) => callOf(seed, query, method, k).hits,
  excluded: (seed: string, query: string, method: string, k: number) => callOf(seed, query, method, k).hits.filter(ref => ref !== seed),
  matched: (seed: string, query: string, method: string, k: number) =>
    callOf(seed, query, method, k + 1).hits.filter(ref => ref !== seed).slice(0, k),
}
type View = keyof typeof VIEWS

function measure(seed: string, hits: string[]) {
  const relevant = relevantTo(seed)
  const sources = new Set([...relevant].map(ref => fixtureOf.get(ref)))
  const found = hits.filter(ref => relevant.has(ref))
  const rankOf = (matches: (ref: string) => boolean) => {
    const position = hits.findIndex(matches)
    return position === -1 ? null : position + 1
  }
  const others = hits.filter(ref => ref !== seed && !relevant.has(ref))
  return {
    count: hits.length,
    beliefs: found.length / relevant.size,
    sources: new Set(found.map(ref => fixtureOf.get(ref))).size / sources.size,
    first: rankOf(ref => relevant.has(ref)),
    contract: rankOf(ref => fixtureOf.get(ref) === "S-03"),
    human: rankOf(ref => fixtureOf.get(ref) === "human"),
    siblings: others.filter(ref => fixtureOf.get(ref) === run.seed).length / Math.max(1, hits.length),
    crossSources: new Set(found.map(ref => fixtureOf.get(ref))).size,
    misleading: others.filter(ref => labels[seed]!.misleading.includes(ref)).length,
    unrelated: others.filter(ref => fixtureOf.get(ref) !== run.seed && !labels[seed]!.misleading.includes(ref)).length,
    missing: [...relevant].filter(ref => !hits.includes(ref)),
  }
}

const QUERIES = ["A", "B", "C"]
const METHODS = ["fusion", "semantic", "lexical"]
const ranks = (found: (number | null)[]) => {
  const present = found.filter(rank => rank !== null)
  return present.length === 0 ? `0/${found.length}` : `${present.length}/${found.length} (median ${quantile(present, 0.5)})`
}

const total = seeds.reduce((sum, seed) => sum + relevantTo(seed).size, 0)
console.log(`Seeds: ${seeds.length}. Labelled relevant references: ${total}, ${seeds.map(seed => relevantTo(seed).size).join("/")} per seed. Heads: ${heads.length}.\n`)
if (run.without.length > 0 || seeds.length < candidates.length) {
  console.log(`Seeds from ${run.seed}, without ${run.without.join(", ") || "nothing"}. Seeds left out because nothing relevant is labelled: ${candidates.length - seeds.length}.\n`)
}
const defaults = seeds.every(seed =>
  QUERIES.every(query => METHODS.every(method => Bun.deepEquals(callOf(seed, query, method, null).hits, callOf(seed, query, method, 10).hits))),
)
console.log(`The default limit gives the same hits as limit 10: ${defaults}. Checkpoints disclosed: ${[...new Set(calls.map(call => call.checkpoint))].join(", ")}. Statuses: ${[...new Set(calls.map(call => call.status))].join(", ")}.\n`)

for (const view of Object.keys(VIEWS) as View[]) {
  console.log(`### View: ${view}\n`)
  const rows = METHODS.flatMap(method =>
    QUERIES.map(query => {
      const at = (k: number) => seeds.map(seed => measure(seed, VIEWS[view](seed, query, method, k)))
      const [five, ten, twenty] = [at(5), at(10), at(20)]
      return [
        method,
        query,
        ...[five, ten, twenty].map(found => fixed(mean(found.map(({ beliefs }) => beliefs)))),
        ...[five, ten, twenty].map(found => fixed(mean(found.map(({ sources }) => sources)))),
        ranks(twenty.map(({ first }) => first)),
        ranks(twenty.map(({ contract }) => contract)),
        ranks(twenty.map(({ human }) => human)),
        fixed(mean(ten.map(({ siblings }) => siblings))),
        fixed(mean(ten.map(({ crossSources }) => crossSources)), 1),
        `${fixed(mean(ten.map(({ misleading }) => misleading)), 1)} / ${fixed(mean(ten.map(({ unrelated }) => unrelated)), 1)}`,
        [five, ten, twenty].map(found => fixed(mean(found.map(({ count }) => count)), 1)).join(" / "),
      ]
    }),
  )
  console.log(
    table(
      ["Method", "Query", "Belief R@5", "R@10", "R@20", "Source R@5", "R@10", "R@20", "First relevant in top 20", "S-03 in top 20", "Feedback in top 20", "Siblings @10", "Relevant sources @10", "Misleading / unrelated @10", "Mean candidates @5/10/20"],
      rows,
    ),
  )
  console.log()
}

console.log("### What each tool adds to fusion at 10 candidates (matched view, summed over seeds)\n")
console.log(
  table(
    ["Query", "Fusion relevant", "Semantic: new relevant / new not relevant", "Lexical: new relevant / new not relevant", "Fusion + both"],
    QUERIES.map(query => {
      const sum = (count: (seed: string) => number) => seeds.reduce((all, seed) => all + count(seed), 0)
      const top = (seed: string, method: string) => VIEWS.matched(seed, query, method, 10)
      const isRelevant = (seed: string) => (ref: string) => relevantTo(seed).has(ref)
      const added = (method: string) => {
        const fresh = (seed: string) => top(seed, method).filter(ref => !top(seed, "fusion").includes(ref))
        return `${sum(seed => fresh(seed).filter(isRelevant(seed)).length)} / ${sum(seed => fresh(seed).filter(ref => !isRelevant(seed)(ref)).length)}`
      }
      const union = (seed: string) => new Set(METHODS.flatMap(method => top(seed, method))).values().filter(isRelevant(seed)).toArray().length
      return [query, `${sum(seed => top(seed, "fusion").filter(isRelevant(seed)).length)}/${total}`, added("semantic"), added("lexical"), `${sum(union)}/${total}`]
    }),
  ),
)

console.log("\n### Latency in ms, all limits\n")
console.log(
  table(
    ["Method", "Calls", "Median", "p90", "Max"],
    METHODS.map(method => {
      const all = calls.filter(call => call.method === method).map(({ ms }) => ms)
      return [method, all.length, fixed(quantile(all, 0.5), 0), fixed(quantile(all, 0.9), 0), fixed(Math.max(...all), 0)]
    }),
  ),
)

console.log("\n### Per seed (matched view)\n")
console.log(
  table(
    ["Seed", "Topic", "Relevant", "Query", "Method", "R@5", "R@10", "R@20", "First", "S-03", "Feedback", "Missing at 20"],
    seeds.flatMap(seed =>
      QUERIES.flatMap(query =>
        METHODS.map(method => {
          const [five, ten, twenty] = [5, 10, 20].map(k => measure(seed, VIEWS.matched(seed, query, method, k)))
          const missing = Object.entries(Object.groupBy(twenty!.missing, ref => fixtureOf.get(ref)!)).map(([fixture, refs]) => `${fixture} ×${refs!.length}`)
          return [short(seed), labels[seed]!.topic, relevantTo(seed).size, query, method, fixed(five!.beliefs), fixed(ten!.beliefs), fixed(twenty!.beliefs), twenty!.first ?? "–", twenty!.contract ?? "–", twenty!.human ?? "–", missing.join(", ") || "none"]
        }),
      ),
    ),
  ),
)

const clusterFile = Bun.file(`${values.out}/clusters.json`)
if (await clusterFile.exists()) {
  const clusters = (await clusterFile.json()) as { refreshMs: number; membership: Record<string, string[]> } & Record<string, Expansion[] & Expansion>
  console.log("\n### Expansion of one Belief (limit 20)\n")
  const rows = ["memory.cluster", "memory.neighbors"].map(capability => {
    const expansions = clusters[capability]!
    const sum = (count: (expansion: Expansion) => number) => expansions.reduce((all, expansion) => all + count(expansion), 0)
    const found = ({ seed, hits }: Expansion) => hits.filter(ref => relevantTo(seed).has(ref))
    const cross = ({ hits }: Expansion) => hits.filter(ref => fixtureOf.get(ref) !== run.seed)
    const unindexed = clusters[`${capability} of an unindexed Belief`] as unknown as Expansion
    return [
      capability,
      `${sum(expansion => found(expansion).length)}/${total}`,
      sum(expansion => found(expansion).filter(ref => !callOf(expansion.seed, "A", "fusion", null).hits.includes(ref)).length),
      sum(expansion => cross(expansion).length),
      sum(expansion => cross(expansion).length - found(expansion).length),
      sum(({ hits }) => hits.filter(ref => fixtureOf.get(ref) === run.seed).length),
      fixed(quantile(expansions.map(({ ms }) => ms), 0.5), 1),
      `${unindexed.hits.length} hits: ${unindexed.limitations[0]}`,
    ]
  })
  console.log(table(["Capability", "Relevant", "Relevant and absent from default search", "Cross-source hits", "Cross-source noise", "Siblings", "Median ms", "Unindexed Belief"], rows))
  const members = Object.values(clusters.membership).map(refs => [...new Set(refs.map(ref => fixtureOf.get(ref)))].join("+") + ` (${refs.length})`)
  console.log(`\nRefresh ${clusters.refreshMs} ms. ${members.length} clusters: ${members.join(", ")}.`)
}
