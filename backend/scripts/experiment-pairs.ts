// The local judgments of the assistance experiment: which pairs to ask about, and back from the answers to the cases. A
// judge gets two records and nothing else: no case, no Seed, no label, no other pair of the same case beside it.
//
//   bun scripts/experiment-pairs.ts ask --in <dir of runs> --out <dir> [--only <cases>]    Writes ask.json and the private map.json
//   bun scripts/experiment-pairs.ts join --answers <file> --map <map.json> --out <file>  Writes the judgments by case
import { parseArgs } from "node:util"
import { z } from "zod"
import { TRACE_EVENT_DATA, TraceEventName } from "@beliefloop/contracts"
import { CorpusIndex, loadCorpus, type RunRecord } from "../evals/investigator/evaluation"
import { LocalLabel, LocalNote, pairsToJudge, wordingOf } from "./experiment-assistance"
import { recordsIn, type ShownRecord } from "./experiment-variants"
import type { Corpus } from "./joint-corpus"

const { positionals: [step], values } = parseArgs({ allowPositionals: true, options: { in: { type: "string" }, out: { type: "string" }, answers: { type: "string" }, map: { type: "string" }, only: { type: "string" } } })
const VERSION = 3
const Place = z.object({ scenario: z.string(), pair: z.tuple([z.string(), z.string()]) })
const PlaceMap = z.record(z.string(), Place.array())

// The records of the last request without tools, which is the final one.
function finalRecords({ units }: RunRecord): ShownRecord[] {
  return units.flatMap(({ events }) => {
    const requests = events.flatMap(({ name, data }) => (name === TraceEventName.CallStarted ? [TRACE_EVENT_DATA[name].parse(data)] : []))
    const texts = requests.flatMap(({ input }) => z.object({ messages: z.array(z.object({ role: z.string(), content: z.unknown() })) }).safeParse(input).data?.messages.slice(0, 1) ?? []).flatMap(({ content }) => (typeof content === "string" && content.includes("\n\nSearched so far: ") ? [content] : []))
    return texts.length > 0 ? recordsIn(texts.at(-1)!) : []
  })
}

if (step === "ask" && values.in && values.out) {
  const corpus = (await loadCorpus(VERSION)) as Corpus
  const files = [...new Bun.Glob("runs/*.json").scanSync(values.in)].toSorted()
  const runs = await Promise.all(files.map(async file => (await Bun.file(`${values.in}/${file}`).json()) as RunRecord))
  const pairs = new Map<string, { id: string; a: object; b: object; places: z.infer<typeof Place>[] }>()
  const only = values.only?.split(",")
  for (const [scenario, own] of Map.groupBy(runs, run => run.scenario)) {
    if (only && !only.includes(scenario)) continue
    // Runs with other evidence add their pairs. The same pair is asked once.
    for (const run of own) {
      const index = new CorpusIndex(corpus, run.refs)
      const nameOf = new Map(corpus.heads.filter(({ fixture }) => run.captures.includes(fixture)).map(head => [wordingOf(head), index.nameOfLabel(head.ref)]))
      for (const [a, b] of pairsToJudge(finalRecords(run))) {
        const [first, second] = [nameOf.get(wordingOf(a)), nameOf.get(wordingOf(b))]
        if (!first || !second) continue
        const shown = [a, b].map(({ subject, aspect, claim, scope, kind }) => ({ subject, aspect, claim, scope, kind }))
        const id = new Bun.CryptoHasher("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 10)
        const entry = pairs.get(id) ?? { id, a: shown[0]!, b: shown[1]!, places: [] }
        if (!entry.places.some(place => place.scenario === scenario)) entry.places.push({ scenario, pair: [first, second] })
        pairs.set(id, entry)
      }
    }
  }
  const all = [...pairs.values()].toSorted((x, y) => x.id.localeCompare(y.id))
  await Bun.write(`${values.out}/ask.json`, `[\n${all.map(({ id, a, b }) => JSON.stringify({ id, a, b })).join(",\n")}\n]\n`)
  await Bun.write(`${values.out}/map.json`, JSON.stringify(Object.fromEntries(all.map(({ id, places }) => [id, places])), null, 1))
  console.log(`${all.length} pairs of ${new Set(all.flatMap(({ places }) => places.map(({ scenario }) => scenario))).size} cases`)
} else if (step === "join" && values.answers && values.map && values.out) {
  const Answer = z.object({ id: z.string(), label: z.enum([...Object.values(LocalLabel), "unrelated"]), direction: z.enum(["a_to_b", "b_to_a"]).default("a_to_b"), sure: z.boolean() })
  const answers = Answer.array().parse(await Bun.file(values.answers).json())
  const places = PlaceMap.parse(await Bun.file(values.map).json())
  const missing = Object.keys(places).filter(id => !answers.some(answer => answer.id === id))
  if (missing.length > 0) throw new Error(`${missing.length} pairs have no answer`)
  const byCase: Record<string, LocalNote[]> = {}
  for (const { id, label, direction, sure } of answers) {
    for (const { scenario, pair: [a, b] } of places[id] ?? []) {
      byCase[scenario] ??= []
      if (label !== "unrelated") byCase[scenario].push({ pair: direction === "a_to_b" ? [a, b] : [b, a], label, isSure: sure })
    }
  }
  await Bun.write(values.out, `${JSON.stringify(byCase, null, 1)}\n`)
  console.log(Object.entries(byCase).map(([scenario, notes]) => `${scenario}: ${notes.length}`).join("\n"))
} else throw new Error("Use ask --in <dir> --out <dir>, or join --answers <file> --map <file> --out <file>")
