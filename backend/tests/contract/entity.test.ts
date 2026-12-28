import { describe, expect, test } from "bun:test"
import { API_OPERATIONS, type ApiOperations, Destination, destinationOf, EntityKey, EntityKind, entityKey, EntityLink, type EntityRef, toLink } from "@beliefloop/contracts/http"
import { EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"

const REFS: Record<EntityKind, EntityRef> = {
  ticket: { kind: "ticket", ticketId: "ticket-1" },
  belief: { kind: "belief", belief: { belief_id: "belief-rule" } },
  source: { kind: "source", source: { source_id: "source-pull-412" } },
  document: { kind: "document", document: "upload-rules.md" },
  judgment: { kind: "judgment", operationId: "investigate-2-1" },
  topic: { kind: "topic", topicId: "topic-upload-limits" },
  member: { kind: "member", memberId: "robin" },
}
const parsed = ({ operation, params, query }: { operation: string; params?: object; query: object }) => {
  const definition = API_OPERATIONS[operation as keyof ApiOperations]
  return { exists: definition !== undefined, params: params === undefined || definition.params.safeParse(params).success, query: definition.query.safeParse(query).success }
}
const VALID = { exists: true, params: true, query: true }

// Every object in the value that has all the fields.
function* withFields(value: unknown, fields: string[]): Generator<any> {
  if (typeof value !== "object" || value === null) return
  if (fields.every(field => field in value)) yield value
  for (const part of Object.values(value)) yield* withFields(part, fields)
}

describe("a reference to a record", () => {
  test.each(Object.values(EntityKind))("%s: has a key and an operation that opens it", kind => {
    const link = toLink(REFS[kind], "Title")
    expect(EntityLink.safeParse(link).error?.issues).toBeUndefined()
    expect(EntityKey.safeParse(link.key).success).toBe(true)
    expect(parsed(link.destination)).toEqual(VALID)
  })

  test("the key of a Belief is its ID alone, and that of a capture leaves out the lines", () => {
    expect(entityKey(REFS.belief)).toBe("belief:belief-rule")
    const lines: EntityRef = { kind: "source", source: { source_id: "source-pull-412", locator: "L8-L9" } }
    expect(entityKey(lines)).toBe(entityKey(REFS.source))
    expect(destinationOf(lines)).toEqual({ operation: "getSourceFragment", params: { sourceId: "source-pull-412" }, query: { locator: "L8-L9" } })
  })
})

test("every destination in the examples names an operation that exists, with parameters that it takes", () => {
  const all = [EXAMPLES, NAMED_EXAMPLES]
  const links = [...withFields(all, ["key", "ref", "destination"])]
  const steps = [...withFields(all, ["code", "scope", "target"])]
  expect(Math.min(links.length, steps.length)).toBeGreaterThan(5)
  for (const { key, ref, destination } of links) {
    expect({ key, destination }).toEqual({ key: entityKey(ref), destination: destinationOf(ref) })
    expect(Destination.safeParse(destination).success, key).toBe(true)
    expect(parsed(destination), key).toEqual(VALID)
  }
  for (const { code, target } of steps) expect(parsed(target), code).toEqual(VALID)
})
