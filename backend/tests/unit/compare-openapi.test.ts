import { expect, test } from "bun:test"
import document from "@beliefloop/api/openapi.json"
import { compareDocuments, type Document } from "../../scripts/compare-openapi"

const answer = (schema: object) => ({ 200: { content: { "application/json": { schema } } } })
const listOf = (operation: object): Document =>
  ({ paths: { "/a": { get: { operationId: "list", "x-access": "member", "x-implementation-status": "implemented", responses: answer({ $ref: "#/components/schemas/Item" }), ...operation } } }, components: { schemas: { Item: { type: "object", required: ["id", "state"], properties: { id: { type: "string" }, state: { type: "string", enum: ["open", "done"] }, next: { $ref: "#/components/schemas/Item" } } } } } }) as never
const earlier = listOf({ parameters: [{ in: "query", name: "limit", schema: { type: "integer", maximum: 50 } }] })
const weigh = (later: Document) => compareDocuments(earlier, later).differences.map(({ weight, at }) => `${weight} ${at}`)
const changed = (change: (copy: any) => void) => {
  const copy = structuredClone(earlier)
  change(copy)
  return copy
}
const item = (copy: any) => copy.components.schemas.Item
const operation = (copy: any) => copy.paths["/a"].get

test("the present document does not differ from itself", () => {
  expect(compareDocuments(document as never, document as never).differences).toEqual([])
})

test.each<[string, (copy: any) => void, string[]]>([
  ["an operation is gone", copy => delete copy.paths["/a"], ["breaking operation"]],
  ["another role is asked for", copy => (operation(copy)["x-access"] = "admin"), ["breaking access"]],
  ["a parameter is new and required", copy => operation(copy).parameters.push({ in: "query", name: "from", required: true, schema: { type: "string" } }), ["breaking query from"]],
  ["a parameter is new and optional", copy => operation(copy).parameters.push({ in: "query", name: "from", schema: { type: "string" } }), ["additive query from"]],
  ["a limit of a request is tighter", copy => (operation(copy).parameters[0].schema.maximum = 10), ["breaking query limit"]],
  ["a field of an answer is gone", copy => delete item(copy).properties.id, ["breaking answer.id"]],
  ["a field of an answer can be missing", copy => (item(copy).required = ["id"]), ["breaking answer.state"]],
  ["a field of an answer is new", copy => (item(copy).properties.at = { type: "string" }), ["additive answer.at"]],
  ["an answer can have a new value", copy => item(copy).properties.state.enum.push("late"), ["notice answer.state"]],
])("says how much it matters that %s", (_, change, expected) => {
  expect(weigh(changed(change))).toEqual(expect.arrayContaining(expected))
  expect(weigh(changed(change)).filter(each => each.startsWith("breaking")).length).toBe(expected.filter(each => each.startsWith("breaking")).length)
})
