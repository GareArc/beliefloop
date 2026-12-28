// The compact answer of phase 0.6: the model decides everything it decides today, but writes each record once with its role,
// and leaves out what is empty. Code rebuilds the answer that the Investigator checks. It moves decisions, it never
// makes one: it reads no key out of a text, adopts no record that is only mentioned, and drops nothing without a word.
import { z } from "zod"
import { type GenerationRequest, Confidence, ReviewDelivery } from "@beliefloop/contracts"
import { Comparison } from "../src/modules/investigation/answer"

// What a record did for the Seed. The model chooses one of them, and the sentence only spells out its choice.
const USED = {
  rule: "the rule, requirement or decision that governs the Seed",
  agrees: "states the same or fits it",
  explains: "covers this very case and accounts for a difference",
  differs: "says or does something else in the same case",
  depends: "relies on the Seed, or sets a limit for it",
  context: "is needed to understand another one",
} as const
const LEFT = {
  other_scope: "It holds for another variant, place or period.",
  other_thing: "It is about something else with a similar name or wording.",
  outdated: "A later record replaced it.",
  only_permits: "It permits the behavior and explains nothing.",
  unconfirmed: "It is only what somebody said.",
  no_consequence: "It differs, and nothing follows from that.",
} as const
type Used = keyof typeof USED
type Left = keyof typeof LEFT
const ROLES = [...Object.keys(USED), ...Object.keys(LEFT)] as [Used | Left, ...(Used | Left)[]]
const isUsed = (role: string): role is Used => role in USED

const RECORDS = `- "records" lists each record that you weighed for this Seed once, as [key, role]. Roles of what you rest on: ${Object.entries(USED).map(([role, what]) => `"${role}" ${what}`).join("; ")}. Roles of what you considered and rest nothing on, at most five: ${Object.entries(LEFT).map(([role, what]) => `"${role}" ${what[0]!.toLowerCase()}${what.slice(1, -1)}`).join("; ")}. Only what stands there counts. A key or a name in a text cites nothing. To cite a source, read it and cite the fragment.
- An inference or a question rests on its own records, whatever "records" says. For a question "about" and "against" count already, so "evidence" names only what it needs besides them.
- Leave out every field that would be empty, except "against" and "urgent", which you always give.`
const URGENT = `- "urgent": true only if the consequence is serious, the evidence is direct and waiting would make it worse, and false if the question can wait. Always say which.`

const replaced = (lines: string[], start: string, text: string) => {
  const at = lines.findIndex(line => line.startsWith(start))
  if (at < 0) throw new Error(`The instructions no longer have a line that starts with ${start}`)
  return lines.with(at, text)
}
export const compactInstructions = (instructions: string) =>
  replaced(replaced(instructions.split("\n"), "- evidence lists the S, B and F keys", RECORDS), "- delivery: ", URGENT).join("\n")

const Text = z.string()
const Cited = z.array(z.string()).optional()
const Question = {
  question: Text.describe("One question a person can answer, naming the case it is about"),
  reason: Text.describe("Why the answer matters and why the records do not settle it"),
  against: z.string().nullable().describe("Key of the record on the other side. Null only if the question is about the wording of one record alone"),
  urgent: z.boolean().describe("Whether somebody has to be told now"),
}
export const CompactSeed = z.object({
  seed: z.string(),
  comparison: z.enum(Comparison),
  rationale: Text.describe("Two sentences at most: which scope applies, and what agrees, differs or explains"),
  records: z.array(z.tuple([z.string(), z.enum(ROLES)])).optional(),
  unknown: z.string().nullish().describe("What could not be established"),
  inferences: z.array(z.object({
    subject: Text, aspect: Text, claim: Text.describe("The conclusion as one self-contained sentence"), scope: Text.describe("Where it holds, and what remains unknown"),
    confidence: z.enum(Confidence), evidence: z.array(z.string()), reason: Text.describe("How the evidence supports the claim"), ask: z.object(Question).nullish(),
  })).max(4).optional(),
  questions: z.array(z.object({ about: z.string().describe("Key of the existing Belief in question"), ...Question, evidence: Cited })).max(4).optional(),
})
const { $schema: _, ...schema } = z.toJSONSchema(CompactSeed, { io: "input", target: "draft-7" })

export type Rebuilt = { entry: unknown; problem: string | null }
// Rebuilds one entry. One of another form stays as it is, with the reason, so that it costs a repair like any other mistake.
export function rebuild(given: unknown): Rebuilt {
  const { data, error } = CompactSeed.safeParse(given)
  if (!data) return { entry: given, problem: error!.issues.map(({ path, message }) => `${path.join(".") || "entry"}: ${message}`).join("; ") }
  const { records = [], unknown = null, inferences = [], questions = [], ...stated } = data
  const roles = new Map<string, Used | Left>()
  for (const [key, role] of records) {
    // Two roles are two decisions. Code does not choose between them.
    if (roles.has(key) && roles.get(key) !== role) return { entry: given, problem: `records: ${key} has the roles "${roles.get(key)}" and "${role}". Give the one that counts` }
    roles.set(key, role)
  }
  const deliveryOf = (urgent: boolean) => (urgent ? ReviewDelivery.Notify : ReviewDelivery.Board)
  const own = [...roles]
  // "Complies with" is what the Investigator calls a rule beside an agreement. A rule beside a difference is departed from.
  const rule = data.comparison === Comparison.Consistent ? (own.find(([, role]) => role === "rule")?.[0] ?? null) : null
  return {
    problem: null,
    entry: {
      ...stated, unknown, rule,
      evidence: own.flatMap(([key, role]) => (isUsed(role) ? [key] : [])),
      inferences: inferences.map(({ ask, ...inference }) => {
        if (!ask) return { ...inference, ask: null }
        const { urgent, ...asked } = ask
        return { ...inference, ask: { ...asked, delivery: deliveryOf(urgent) } }
      }),
      questions: questions.map(({ urgent, evidence = [], ...asked }) => ({ ...asked, evidence, delivery: deliveryOf(urgent) })),
      set_aside: own.flatMap(([key, role]) => (isUsed(role) ? [] : [{ key, why: LEFT[role] }])),
    },
  }
}

const Results = z.object({ results: z.array(z.unknown()) })
const EARLIER = "\nEarlier result: "

// One investigation in the compact form. It remembers what the model wrote, because a repair has to show that and not what
// code made of it.
export function createCompact() {
  const written = new Map<string, { entry: unknown; problem: string | null }>()
  const output = z.preprocess(given => {
    const { data } = Results.safeParse(given)
    if (!data) return given
    return { results: data.results.map(entry => {
      const { entry: rebuilt, problem } = rebuild(entry)
      written.set(JSON.stringify(rebuilt), { entry, problem })
      return rebuilt
    }) }
  }, z.object({ results: z.array(z.unknown().meta(schema)) }))
  const restore = (text: string) => text.split("\n").map(line => {
    const known = line.startsWith(EARLIER.trimStart()) ? written.get(line.slice(EARLIER.length - 1)) : undefined
    return known ? `${known.problem ? `- ${known.problem}\n` : ""}${EARLIER.trimStart()}${JSON.stringify(known.entry)}` : line
  }).join("\n")
  return <T>(request: GenerationRequest<T>): GenerationRequest<T> => ({
    ...request,
    instructions: compactInstructions(request.instructions),
    messages: request.messages.map(message => (message.role === "user" ? { ...message, content: restore(message.content) } : message)),
    output: output as unknown as GenerationRequest<T>["output"],
  })
}
