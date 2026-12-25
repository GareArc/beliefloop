// Counts one run of the development example from two inputs: what the run recorded, and what a reader wrote about each
// question. The reader says only which matters a question asks about and whether it is unsupported. Everything else
// follows from that and from the recorded states, so that two readers and two runs are counted in the same way.

export const Relation = { First: "first of its matter", Same: "same as an earlier Ticket", Complementary: "complementary", Unsupported: "unsupported" } as const
export type Relation = (typeof Relation)[keyof typeof Relation]

// `matters` are the decisions or facts that the question asks for, written as `<client>_<what>`.
export type Reading = { matters: string[]; unsupported?: boolean }
export type Question = { id: string; state: string }
export type Leaf = { location: string; line: number | null }

// The four findings that the example holds. Each needs a change on one side and a recorded statement on the other.
const RESOLUTION = "resolution-"
const RULE = "upload-rules.md"
type Side = (leaf: Leaf) => boolean
const cites = (part: string, line?: number): Side => leaf => leaf.location.includes(part) && (line === undefined || leaf.line === line)
const either = (...sides: Side[]): Side => leaf => sides.some(side => side(leaf))
export const FINDINGS: Record<string, { change: Side; statement: Side }> = {
  web_limit: { change: cites("pull/41"), statement: either(cites(RULE, 2), cites(RESOLUTION)) },
  web_scanner: { change: cites("pull/41"), statement: cites(RULE, 4) },
  mobile_limit: { change: cites("pull/46"), statement: either(cites(RULE, 3), cites(RESOLUTION)) },
  mobile_scanner: { change: cites("pull/46"), statement: either(cites(RULE, 4), cites(RESOLUTION)) },
}

// `null` if the question is about none of the four findings, so that nobody wrote down what it has to cite.
export function citesBothSides({ matters }: Reading, leaves: Leaf[]): boolean | null {
  const known = matters.flatMap(matter => FINDINGS[matter] ?? [])
  if (known.length === 0) return null
  return known.every(({ change, statement }) => leaves.some(change) && leaves.some(statement))
}

type Refs = { source_refs: { source_id: string; locator?: string }[]; premise_refs: { belief_id: string; revision: number }[] }

// The captures to which this evidence leads only as a whole, through every premise. Each reference is valid, but none of
// them shows a reader the line that counts. Whether a line that is named is the right one is not counted here.
export function wholeOnly(evidence: Refs, basisOf: (ref: string) => Refs | undefined): string[] {
  const [whole, located, seen] = [new Set<string>(), new Set<string>(), new Set<string>()]
  const follow = ({ source_refs, premise_refs }: Refs) => {
    for (const { source_id, locator } of source_refs) (locator ? located : whole).add(source_id)
    for (const { belief_id, revision } of premise_refs) {
      const ref = `${belief_id}@${revision}`
      const basis = seen.has(ref) ? undefined : basisOf(ref)
      seen.add(ref)
      if (basis) follow(basis)
    }
  }
  follow(evidence)
  return [...whole].filter(id => !located.has(id))
}

const clientOf = ({ matters }: Reading) => matters[0]!.split("_")[0]

// The questions stand in the order in which they were published or asked.
export function count(questions: Question[], readingOf: (id: string) => Reading) {
  const published = questions.filter(({ state }) => state === "published").map(({ id }) => ({ id, ...readingOf(id) }))
  const asked = new Set<string>()
  const relations = new Map<string, Relation>()
  for (const { id, matters, unsupported } of published) {
    if (unsupported) {
      relations.set(id, Relation.Unsupported)
      continue
    }
    const isNew = matters.filter(matter => !asked.has(matter))
    relations.set(id, isNew.length === 0 ? Relation.Same : isNew.length === matters.length ? Relation.First : Relation.Complementary)
    for (const matter of matters) asked.add(matter)
  }

  // A suppression is false if a supported question asks for something that no supported Ticket of the run asks for.
  const suppressed = questions.filter(({ state }) => state === "suppressed").map(({ id }) => ({ id, ...readingOf(id) }))
  const falseSuppressions = suppressed.filter(({ matters, unsupported }) => !unsupported && matters.some(matter => !asked.has(matter)))
  const raised = new Set(questions.map(({ id }) => readingOf(id)).flatMap(({ matters, unsupported }) => (unsupported ? [] : matters)))

  const pairs = { duplicate: 0, complementary: 0, independent: 0, unsupported: 0 }
  published.forEach((earlier, at) => {
    for (const later of published.slice(at + 1)) {
      if ((earlier.unsupported || later.unsupported) && clientOf(earlier) === clientOf(later)) pairs.unsupported += 1
      else if (later.matters.every(matter => earlier.matters.includes(matter))) pairs.duplicate += 1
      else if (later.matters.some(matter => earlier.matters.includes(matter))) pairs.complementary += 1
      else pairs.independent += 1
    }
  })

  return {
    questions: questions.length,
    published: published.length,
    suppressed: suppressed.length,
    relations,
    falseSuppressions: falseSuppressions.map(({ id }) => id),
    // Whole findings that somebody raised with support and that no Ticket of the run asks about.
    lost: [...raised].filter(matter => !asked.has(matter)),
    findings: Object.fromEntries(
      Object.keys(FINDINGS).map(matter => [matter, asked.has(matter) ? "published" : raised.has(matter) ? "suppressed" : "not raised"]),
    ),
    unsupportedDeployment: {
      published: published.filter(({ matters, unsupported }) => unsupported && matters.some(matter => matter.endsWith("_deployment"))).map(({ id }) => id),
      suppressed: suppressed.filter(({ matters, unsupported }) => unsupported && matters.some(matter => matter.endsWith("_deployment"))).map(({ id }) => id),
    },
    pairs,
  }
}
