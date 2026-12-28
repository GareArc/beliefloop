// Hints for the final answer: names that records share, found by code, prepared judgments about pairs of records, and paths
// that code composes from these. A hint is never evidence. The records stay complete beside it.
import { z } from "zod"
import type { ShownRecord } from "./experiment-variants"

// What a local judge may say about two records without knowing anything else. The order of a pair counts.
export const LocalLabel = {
  Same: "same_thing",
  Uses: "uses",
  Governs: "governed_by",
  Exception: "exception",
  Conflict: "conflict",
  Replaced: "replaced_by",
  Elsewhere: "different_scope",
} as const
export type LocalLabel = (typeof LocalLabel)[keyof typeof LocalLabel]
const SAYS: Record<LocalLabel, (a: string, b: string) => string> = {
  same_thing: (a, b) => `${a} and ${b} may be about the same thing`,
  uses: (a, b) => `${a} may use or depend on ${b}`,
  governed_by: (a, b) => `${b} may be a rule or a limit for ${a}`,
  exception: (a, b) => `${b} may be an exception or an explanation for ${a}`,
  conflict: (a, b) => `${a} and ${b} may not fit together`,
  replaced_by: (a, b) => `${b} may be later and replace ${a}`,
  different_scope: (a, b) => `${a} and ${b} sound alike but may hold for different cases`,
}
export const LocalNote = z.object({ pair: z.tuple([z.string(), z.string()]), label: z.enum(LocalLabel), isSure: z.boolean() })
export type LocalNote = z.infer<typeof LocalNote>

// The same text for a Belief of the corpus and for a record of a request.
export function wordingOf(record: object): string {
  const { subject, aspect, claim } = record as Record<string, unknown>
  return [subject, aspect, claim].join("\n")
}

export type Link = { names: string[]; in: string[] }

const IDENTIFIER = /[\p{L}_][\p{L}\p{N}]*(?:[_./:-][\p{L}\p{N}]+)+|\p{Ll}+\p{Lu}[\p{L}\p{N}]*|\p{Lu}[\p{L}]*\d+|\p{Lu}{2,}[\p{L}\p{N}]*/gu
const KEY_OR_LINE = /^[SBDFL]\d+$/
const WORD = /\p{L}{5,}/gu
// Words of any subject. They would link records that share nothing else.
const COMMON = new Set("about above after again against allow allowed allows always amount another asked because before being below between change changed changes claim could current declares default describes different does during earlier either every file first following given gives group have hours into itself known later least lists longer minutes month months names never number often only other others period record records requires returns rule rules same says seconds should shows since source stated states still text than their them then there these they thing this those through time times today under until using value values version what when where whether which while whole will with within without would year years".split(" "))
const MOST_LINKS = 20
const textOf = ({ subject, aspect, claim, scope, text, location }: ShownRecord) => [subject, aspect, claim, scope, text, location].filter(value => typeof value === "string").join(" ")
const sourcesOf = ({ sources, source }: ShownRecord) => [...(Array.isArray(sources) ? sources : []), ...(typeof source === "string" ? [source] : [])].map(name => String(name).split(" ")[0]!)

// Identifiers and words of a record, without those of any subject.
function namesIn(record: ShownRecord): { identifiers: string[]; words: string[] } {
  const text = textOf(record)
  const identifiers = (text.match(IDENTIFIER) ?? []).filter(name => !KEY_OR_LINE.test(name)).map(name => name.toLowerCase())
  return { identifiers, words: (text.toLowerCase().match(WORD) ?? []).filter(word => !COMMON.has(word)) }
}

// Names and rare words that records of different sources share. A word that many records hold connects nothing.
export function linksByCode(records: ShownRecord[]): Link[] {
  const holders = new Map<string, Set<string>>()
  const identifiers = new Set<string>()
  for (const record of records) {
    const own = namesIn(record)
    for (const name of own.identifiers) identifiers.add(name)
    for (const name of new Set([...own.identifiers, ...own.words])) holders.set(name, (holders.get(name) ?? new Set()).add(record.key))
  }
  const sources = new Map(records.map(record => [record.key, sourcesOf(record)]))
  const rare = Math.max(3, Math.round(records.length / 6))
  const spansSources = (keys: Set<string>) => {
    const [first, ...others] = [...keys].map(key => sources.get(key)!)
    return others.some(other => !other.some(source => first!.includes(source)))
  }
  const shared = [...holders].filter(([, keys]) => keys.size > 1 && keys.size <= rare && spansSources(keys))
  // The same records often share several names, which are one link.
  const links = [...Map.groupBy(shared, ([, keys]) => [...keys].join(" "))].map(([keys, own]) => {
    const names = own.map(([name]) => name).toSorted((a, b) => Number(identifiers.has(b)) - Number(identifiers.has(a)) || b.length - a.length)
    return { names: names.slice(0, 4), in: keys.split(" "), weight: Math.min(own.length, 4) + (identifiers.has(names[0]!) ? 2 : 0) + (keys.startsWith("S") ? 2 : 0) }
  })
  return links.toSorted((a, b) => b.weight - a.weight).slice(0, MOST_LINKS).map(({ weight: _, ...link }) => link)
}

const MOST_PAIRS = 25
// The pairs that a local judge would be asked about: Beliefs that share a name, those with a Seed first, then by how much
// they share. It uses only the texts, so it can also miss the pair that matters.
export function pairsToJudge(records: ShownRecord[]): [ShownRecord, ShownRecord][] {
  const beliefs = records.filter(({ key }) => !key.startsWith("F") && !key.startsWith("D"))
  const names = new Map(beliefs.map(record => [record.key, new Set(Object.values(namesIn(record)).flat())]))
  const spread = Map.groupBy([...names.values()].flatMap(own => [...own]), name => name)
  const weightOf = (a: string, b: string) => [...names.get(a)!].filter(name => names.get(b)!.has(name)).reduce((sum, name) => sum + 1 / (spread.get(name)!.length - 1), 0)
  const pairs = beliefs.flatMap((a, position) => beliefs.slice(position + 1).map(b => ({ pair: [a, b] as [ShownRecord, ShownRecord], weight: weightOf(a.key, b.key) * (a.key.startsWith("S") || b.key.startsWith("S") ? 2 : 1) })))
  return pairs.filter(({ pair: [a, b], weight }) => weight > 0 && !(a.key.startsWith("S") && b.key.startsWith("S"))).toSorted((a, b) => b.weight - a.weight).slice(0, MOST_PAIRS).map(({ pair }) => pair)
}

const CONNECTS: ReadonlySet<LocalLabel> = new Set([LocalLabel.Same, LocalLabel.Uses, LocalLabel.Governs, LocalLabel.Conflict, LocalLabel.Exception])
const ENDS: ReadonlySet<LocalLabel> = new Set([LocalLabel.Governs, LocalLabel.Conflict, LocalLabel.Exception])
// What touches a Seed, or a record that a judgment connects with a Seed.
export function aroundSeeds(notes: LocalNote[]): LocalNote[] {
  const isSeed = (key: string) => key.startsWith("S")
  const near = new Set(notes.filter(({ pair, label }) => pair.some(isSeed) && CONNECTS.has(label)).flatMap(({ pair }) => pair))
  return notes.filter(({ pair, label }) => pair.some(isSeed) || (label !== LocalLabel.Same && pair.some(key => near.has(key))))
}

const MOST_STEPS = 3
const MOST_PATHS = 8

// Paths of two or three steps from a Seed to a record that may govern, contradict or explain. Direct pairs are no path.
export function pathsOf(notes: LocalNote[], records: ShownRecord[]): string[][] {
  const steps = notes.filter(({ label }) => CONNECTS.has(label)).flatMap(({ pair: [a, b], label }) => [{ from: a, to: b, label }, { from: b, to: a, label }])
  const direct = (seed: string) => new Set(steps.filter(({ from, label }) => from === seed && ENDS.has(label)).map(({ to }) => to))
  const found: string[][] = []
  for (const { key: seed } of records.filter(({ key }) => key.startsWith("S"))) {
    let open = [[seed]]
    const met = new Set([seed, ...direct(seed)])
    for (let length = 1; length <= MOST_STEPS; length += 1) {
      const next: string[][] = []
      for (const path of open) for (const { from, to, label } of steps) {
        if (from !== path.at(-1) || path.includes(to) || to.startsWith("S")) continue
        if (length > 1 && ENDS.has(label) && !met.has(to)) {
          met.add(to)
          found.push([...path, to])
        }
        next.push([...path, to])
      }
      open = next
    }
  }
  return found.slice(0, MOST_PATHS)
}

const INTRODUCTION = `Hints, prepared by code and by a small model that saw only names or two records at a time. They are no evidence and nothing may be cited for them. Each can be wrong, beside the point or missing. Check what you use against the records, and look for what the hints do not mention.`

export function renderAssistance({ links, local, paths }: { links: Link[]; local: LocalNote[]; paths: string[][] }): string {
  const parts = [
    ...(links.length > 0 ? [`Names that records of different sources share, which does not say that they mean the same:\n${links.map(({ names, in: keys }) => `${keys.join(", ")}: ${names.join(", ")}`).join("\n")}`] : []),
    ...(local.length > 0 ? [`Pairs:\n${local.map(({ pair, label, isSure }) => `${SAYS[label](...pair)}${isSure ? "" : " (doubtful)"}`).join("\n")}`] : []),
    ...(paths.length > 0 ? [`Possible paths:\n${paths.map(path => path.join(" -> ")).join("\n")}`] : []),
  ]
  return parts.length > 0 ? `${INTRODUCTION}\n${parts.join("\n")}` : ""
}

// ---- Damage on purpose, the same for every run

const LABELS = Object.values(LocalLabel)
const drawn = (text: string, below: number) => Number(BigInt(`0x${new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 12)}`) % BigInt(below))

export function damage(kind: "wrong" | "incomplete" | "misleading", notes: LocalNote[], { labelled, names, seeds }: { labelled: string[]; names: string[]; seeds: string[] }): LocalNote[] {
  if (kind === "incomplete") return notes.filter(({ pair }) => !pair.some(name => labelled.includes(name)))
  if (kind === "wrong") {
    return notes.map((note, index) => {
      const mark = `${note.pair.join()} ${index}`
      if (drawn(mark, 3) > 0) return note
      const others = LABELS.filter(label => label !== note.label)
      return { ...note, label: others[drawn(`${mark} label`, others.length)]!, isSure: true }
    })
  }
  const unrelated = names.filter(name => !labelled.includes(name) && !seeds.includes(name) && !notes.some(({ pair }) => pair.includes(name)))
  const pool = unrelated.length > 0 ? unrelated : names.filter(name => !labelled.includes(name) && !seeds.includes(name))
  const invented = pool.length === 0 ? [] : seeds.flatMap(seed => [LocalLabel.Exception, LocalLabel.Conflict].map((label): LocalNote => ({ pair: [seed, pool[drawn(`${seed} ${label}`, pool.length)]!], label, isSure: true })))
  return [...invented, ...notes]
}
