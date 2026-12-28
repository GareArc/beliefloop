import { z } from "zod"
import { type ExecutionContext, TOPIC_LIMITS, TopicProposal } from "@beliefloop/contracts"
import { normalizeName, type TopicEntry, type Topics } from "../topics"
import { tracedCall } from "../trace"
import type { Key } from "./evidence"

// What a proposing role may ask of the topic catalog, active and pending entries alike.
export type TopicCatalog = Pick<Topics, "suggest" | "describe">

// The least that lets a model reuse an entry. It never sees the whole catalog.
const SHOWN = 8
const BRIEF_CHARS = 100
const QUERY_CHARS = 8_000

// As a model answers: the key of an entry that it was shown, or a new one. Whatever is neither counts as none, because
// no Topic is worth a repair.
export const TopicChoices = z
  .array(z.union([z.string(), z.object({ name: z.string(), description: z.string() })]))
  .catch([])
  .default([])
  .describe(`Topics to file the question under: the T key of an existing one, or for a new one a name of at most ${TOPIC_LIMITS.nameChars} characters and a description of at most ${TOPIC_LIMITS.descriptionChars}. Empty if none fits`)
type TopicChoice = z.infer<typeof TopicChoices>[number]

export const TOPIC_GUIDANCE = `Topics
- A Topic is a lasting area of the product under which people find several questions, such as "Calendar sync". It is neither the wording nor the cause of one question. It is no evidence and says nothing about whether to ask.
- "topics" of a question names at most ${TOPIC_LIMITS.perQuestion}. Use the T key of an existing one if it fits. Only if none fits and the area is clear, give a new one a short general name and describe the area in one sentence. Leave it empty if you are unsure. Do not investigate for it.`

const brief = (text: string) => (text.length > BRIEF_CHARS ? `${text.slice(0, BRIEF_CHARS)} [cut]` : text)

// The entries that one run was shown, under short keys, so that a model can neither invent nor misspell an ID. A catalog
// that cannot answer costs the questions their Topics and nothing else.
export function createTopicShelf(catalog: TopicCatalog, { trace, signal }: Pick<ExecutionContext, "trace" | "signal">) {
  const shown = new Map<Key, TopicEntry>()

  function keyOf(entry: TopicEntry): Key {
    const known = [...shown].find(([, { id }]) => id === entry.id)?.[0]
    const key = known ?? `T${shown.size + 1}`
    shown.set(key, entry)
    return key
  }

  // Null if the catalog could not answer.
  async function ask(operation: string, input: object, work: () => Promise<TopicEntry[]>): Promise<{ key: Key; entry: TopicEntry }[] | null> {
    try {
      const { result } = await tracedCall(trace, operation, input, work)
      return result.map(entry => ({ key: keyOf(entry), entry }))
    } catch {
      signal.throwIfAborted()
      return null
    }
  }

  const listed = ({ key, entry: { name, description } }: { key: Key; entry: TopicEntry }) => ({ key, name, description: brief(description) })

  function proposalOf(choice: TopicChoice): TopicProposal | null {
    const name = normalizeName(typeof choice === "string" ? choice : choice.name)
    const entry = (typeof choice === "string" && shown.get(choice.trim())) || [...shown.values()].find(known => normalizeName(known.name) === name)
    return entry ? { tagId: entry.id } : (TopicProposal.safeParse(choice).data ?? null)
  }

  return {
    async search(text: string) {
      const found = await ask("topics.search", { text: text.slice(0, QUERY_CHARS), limit: SHOWN }, () => catalog.suggest(text.slice(0, QUERY_CHARS), SHOWN))
      return found?.map(listed) ?? null
    },
    async get(keys: Key[]) {
      const tagIds = keys.flatMap(key => shown.get(key)?.id ?? [])
      const found = await ask("topics.get", { tagIds }, () => catalog.describe(tagIds))
      return found?.map(({ key, entry: { name, description, isActive, findings } }) => ({ key, name, description, isActive, findings })) ?? null
    },
    show: () => [...shown].map(([key, entry]) => listed({ key, entry })),
    // Exact IDs for what was shown, each once, and what could not be used.
    select(choices: TopicChoice[]): { topics: TopicProposal[]; ignored: TopicChoice[] } {
      const topics = new Map<string, TopicProposal>()
      const ignored: TopicChoice[] = []
      for (const choice of choices) {
        const proposal = proposalOf(choice)
        const key = proposal && ("tagId" in proposal ? proposal.tagId : normalizeName(proposal.name))
        if (!key || (topics.size === TOPIC_LIMITS.perQuestion && !topics.has(key))) ignored.push(choice)
        else if (!topics.has(key)) topics.set(key, proposal)
      }
      return { topics: [...topics.values()], ignored }
    },
  }
}
export type TopicShelf = ReturnType<typeof createTopicShelf>
