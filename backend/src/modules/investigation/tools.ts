import { z } from "zod"
import { BeliefRef, type CapabilityDescriptor, type JsonSchema, type JsonValue, SearchQuery } from "@beliefloop/contracts"
import type { Evidence, Key } from "./evidence"

// The stable Cognitive Interface operations, which exist in every run.
export const StableTool = { Search: "search", Get: "get", ReadSource: "read_source" } as const

// Only with a topic catalog. They find where a question can be filed and are no evidence.
export const TopicTool = { Search: "search_topics", Get: "get_topics" } as const

export const GetInput = z.object({ keys: z.array(z.string()).min(1).max(10) })
export const ReadSourceInput = z.object({ source: z.string(), lines: z.string().optional() })

export const SearchTopicsInput = z.object({ text: z.string().min(1) })
export const GetTopicsInput = z.object({ keys: z.array(z.string()).min(1).max(10) })

const toSchema = (schema: z.ZodType): JsonSchema => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input", target: "draft-7" })
  return rest as JsonSchema
}

const STABLE: CapabilityDescriptor[] = [
  {
    name: StableTool.Search,
    description:
      "Search all recorded Beliefs in natural language. Returns ranked candidates and opens the best ones. " +
      "It ranks by similarity: a hit is a lead, and a miss proves nothing.",
    input_schema: toSchema(SearchQuery),
  },
  {
    name: StableTool.Get,
    description:
      "Open exact Beliefs by key: candidates that were not opened, premises, a replacement, or a Belief that was " +
      "opened for another Seed only.",
    input_schema: toSchema(GetInput),
  },
  {
    name: StableTool.ReadSource,
    description:
      'Read the original text behind a Belief: source "D1" with lines such as "L3-L9", or without lines for the whole ' +
      "source. Returns a fragment that can be cited as evidence.",
    input_schema: toSchema(ReadSourceInput),
  },
]

const TOPICS: CapabilityDescriptor[] = [
  {
    name: TopicTool.Search,
    description: "Find existing Topics by name or area, only to file a question that you are about to ask.",
    input_schema: toSchema(SearchTopicsInput),
  },
  {
    name: TopicTool.Get,
    description: "Read the full description of Topics by their T keys and see how many published questions they hold.",
    input_schema: toSchema(GetTopicsInput),
  },
]

// Vendors accept only these names for a tool.
const TOOL_NAME_CHARS = 64
const toToolName = (capability: string) => capability.replace(/[^A-Za-z0-9_-]/g, "_")

// A description or schema can come from any projection, so its share of every request is bounded.
const DESCRIPTION_CHARS = 2_000
const SCHEMA_CHARS = 8_000

export type Tool = { name: string; capability: string | null; schema: JsonSchema; descriptor: CapabilityDescriptor }
export type Toolbox = { tools: Map<string, Tool>; withheld: { capability: string; why: string }[] }

// What the model may call in this run: the stable operations and whatever optional capabilities exist right now, each
// with its own description and input schema. Two that would get the same name are both withheld, so that a call can never
// reach another capability than the model meant, and none can take the place of a stable operation.
export function buildToolbox(capabilities: CapabilityDescriptor[], seeds: Key[], hasTopics = false): Toolbox {
  const own = hasTopics ? [...STABLE, ...TOPICS] : STABLE
  const names = [...own.map(({ name }) => name), ...capabilities.map(({ name }) => toToolName(name))]
  const withheld: Toolbox["withheld"] = []
  const tools = new Map(own.map(tool => [tool.name, toTool(tool, null, seeds)]))
  for (const capability of capabilities) {
    const name = toToolName(capability.name)
    const why =
      names.filter(other => other === name).length > 1
        ? "its tool name is not unique"
        : name.length > TOOL_NAME_CHARS
          ? "its name is too long for a tool"
          : JSON.stringify(capability.input_schema).length > SCHEMA_CHARS
            ? "its input schema is too large"
            : null
    if (why) withheld.push({ capability: capability.name, why })
    else tools.set(name, toTool({ ...capability, name }, capability.name, seeds))
  }
  return { tools, withheld }
}

// The tool's own input stays as it is, one level down, beside the Seeds that the call is for. That binding is what
// lets code tell for which Seed something was read.
function toTool({ name, description, input_schema }: CapabilityDescriptor, capability: string | null, seeds: Key[]): Tool {
  const { $schema: _, ...own } = input_schema
  const shown = description.length > DESCRIPTION_CHARS ? `${description.slice(0, DESCRIPTION_CHARS)} [cut]` : description
  const input = moveReferences(own, "#/properties/input")
  const schema = {
    type: "object",
    properties: { seeds: { type: "array", items: { type: "string", enum: seeds }, minItems: 1 }, input },
    required: ["seeds", "input"],
  }
  return { name, capability, schema: own, descriptor: { name, description: shown, input_schema: schema } }
}

// A local pointer such as `#/$defs/Ref` counts from the root, which is now one level up.
function moveReferences(schema: JsonValue, root: string): JsonValue {
  if (Array.isArray(schema)) return schema.map(item => moveReferences(item, root))
  if (schema === null || typeof schema !== "object") return schema
  return Object.fromEntries(
    Object.entries(schema).map(([name, value]) => {
      if (name === "$ref" && typeof value === "string" && value.startsWith("#")) return [name, root + value.slice(1)]
      return [name, moveReferences(value, root)]
    }),
  )
}

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const MAX_DEPTH = 8

// Every schema that could describe a value at this place: through local pointers and through alternatives.
function alternatives(schema: JsonValue | undefined, root: JsonSchema, depth = 0): { [key: string]: JsonValue }[] {
  if (!isObject(schema) || depth > MAX_DEPTH) return []
  const { $ref } = schema
  const target =
    typeof $ref === "string" && $ref.startsWith("#/")
      ? $ref.slice(2).split("/").reduce<JsonValue | undefined>((at, step) => (isObject(at) ? at[step] : undefined), root)
      : undefined
  const branches = [schema.anyOf, schema.oneOf, schema.allOf].flatMap(list => (Array.isArray(list) ? list : []))
  return [schema, ...[target, ...branches].flatMap(branch => alternatives(branch, root, depth + 1))]
}

const REFERENCE_FIELDS = Object.keys(BeliefRef.shape)
const describesReference = ({ properties }: { [key: string]: JsonValue }) =>
  isObject(properties) && REFERENCE_FIELDS.every(field => field in properties)

// Puts the exact reference where the model named a Belief by key. The schema alone says where a whole reference is
// expected, so this works for any capability. Other text, such as a query that mentions "B2", stays as it is.
export function withExactReferences(input: JsonValue, root: JsonSchema, evidence: Pick<Evidence, "refOf">): JsonValue {
  function resolve(value: JsonValue, schemas: { [key: string]: JsonValue }[], depth: number): JsonValue {
    if (depth > MAX_DEPTH) return value
    if (typeof value === "string") return (schemas.some(describesReference) && evidence.refOf(value)) || value
    if (Array.isArray(value)) {
      const items = schemas.flatMap(({ items }) => alternatives(items, root))
      return value.map(item => resolve(item, items, depth + 1))
    }
    if (!isObject(value)) return value
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => {
        // A model that follows the schema to the letter writes the key as the ID.
        const named = name === "belief_id" && typeof item === "string" ? evidence.refOf(item) : undefined
        if (named) return [name, named.belief_id]
        const own = schemas.flatMap(({ properties }) => (isObject(properties) ? alternatives(properties[name], root) : []))
        return [name, resolve(item, own, depth + 1)]
      }),
    )
  }
  return resolve(input, alternatives(root, root), 0)
}
