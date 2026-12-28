// Compares two OpenAPI documents of this server by operation, and says what a client of the earlier one would notice.
// Usage: bun scripts/compare-openapi.ts <earlier.json> <later.json> [--json]. It ends with 1 if something breaks a client.

type Schema = { $ref?: string; type?: string | string[]; enum?: unknown[]; const?: unknown; properties?: Record<string, Schema>; required?: string[]; items?: Schema; additionalProperties?: Schema | boolean; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; [keyword: string]: unknown }
type Content = { content?: Record<string, { schema?: Schema }> }
type Operation = { operationId: string; "x-access"?: string; "x-implementation-status"?: string; parameters?: { name: string; in: string; required?: boolean; schema?: Schema }[]; requestBody?: Content & { required?: boolean }; responses: Record<string, Content> }
export type Document = { paths: Record<string, Record<string, Operation>>; components?: { schemas?: Record<string, Schema> } }

// - breaking: a request that was right is refused, or an answer lacks what it had.
// - notice: a client that handles every value that it knows can meet one that it does not know.
// - additive: nothing that a client of the earlier document could notice.
export type Weight = "breaking" | "notice" | "additive"
export type Difference = { operationId: string; weight: Weight; at: string; what: string }
type Side = "request" | "response"

const LIMITS = ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format", "exclusiveMinimum", "exclusiveMaximum"] as const
const show = (value: unknown) => JSON.stringify(value) ?? "nothing"

export function compareDocuments(earlier: Document, later: Document): { rows: { operationId: string; earlier: string; later: string }[]; differences: Difference[] } {
  const listed = (document: Document) => new Map(Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => [operation.operationId, { method, path, operation }] as const)))
  const [before, after] = [listed(earlier), listed(later)]
  const differences: Difference[] = []
  const rows = [...new Set([...before.keys(), ...after.keys()])].sort().map(operationId => ({
    operationId,
    earlier: before.get(operationId)?.operation["x-implementation-status"] ?? "absent",
    later: after.get(operationId)?.operation["x-implementation-status"] ?? "absent",
  }))

  for (const [operationId, old] of before) {
    const note = (weight: Weight, at: string, what: string) => void differences.push({ operationId, weight, at, what })
    const now = after.get(operationId)
    if (!now) {
      note("breaking", "operation", "is gone")
      continue
    }
    if (old.method !== now.method || old.path !== now.path) note("breaking", "route", `${old.method} ${old.path} became ${now.method} ${now.path}`)
    if (old.operation["x-access"] !== now.operation["x-access"]) note("breaking", "access", `${old.operation["x-access"]} became ${now.operation["x-access"]}`)

    const parameters = new Map((now.operation.parameters ?? []).map(each => [`${each.in} ${each.name}`, each]))
    for (const known of old.operation.parameters ?? []) {
      const at = `${known.in} ${known.name}`
      const same = parameters.get(at)
      if (!same) note("breaking", at, "is gone")
      else {
        if (same.required && !known.required) note("breaking", at, "is required now")
        compareSchemas(known.schema, same.schema, "request", at)
      }
      parameters.delete(at)
    }
    for (const [at, { required }] of parameters) note(required ? "breaking" : "additive", at, required ? "is new and required" : "is new and optional")

    const bodyOf = ({ content }: Content = {}) => Object.values(content ?? {})[0]?.schema
    if (!old.operation.requestBody !== !now.operation.requestBody) note("breaking", "body", "a body appeared or is gone")
    compareSchemas(bodyOf(old.operation.requestBody), bodyOf(now.operation.requestBody), "request", "body")

    for (const [status, response] of Object.entries(old.operation.responses)) {
      const same = now.operation.responses[status]
      // An operation that is built does not answer 501 any more.
      if (!same) note(status === "501" ? "additive" : "breaking", `answer ${status}`, "is gone")
      else if (show(Object.keys(response.content ?? {})) !== show(Object.keys(same.content ?? {}))) note("breaking", `answer ${status}`, "has another media type")
      else if (status === "200") compareSchemas(bodyOf(response), bodyOf(same), "response", "answer")
    }
    for (const status of Object.keys(now.operation.responses)) if (!(status in old.operation.responses)) note("notice", `answer ${status}`, "is new")

    function compareSchemas(a: Schema | undefined, b: Schema | undefined, side: Side, at: string, path: readonly string[] = []): void {
      if (a?.$ref !== undefined && b?.$ref !== undefined) {
        const pair = `${a.$ref} ${b.$ref}`
        if (path.includes(pair)) return
        path = [...path, pair]
      }
      const [from, to] = [resolved(earlier, a), resolved(later, b)]
      if (!from || !to || show(from) === show(to) && a?.$ref === undefined && !show(from).includes("$ref")) {
        if (!from !== !to) note("breaking", at, "a schema appeared or is gone")
        return
      }
      if (show(from.type) !== show(to.type)) note("breaking", at, `${show(from.type)} became ${show(to.type)}`)
      const values = ({ enum: some, const: one }: Schema) => some ?? (one === undefined ? undefined : [one])
      const [had, has] = [values(from), values(to)]
      if (show(had) !== show(has)) {
        const gone = had?.filter(value => !has?.includes(value)) ?? []
        const added = has?.filter(value => !had?.includes(value)) ?? []
        if (!had || !has) note((side === "request") === !has ? "additive" : "breaking", at, had ? "takes any value now" : "takes only some values now")
        if (had && has && gone.length > 0) note(side === "request" ? "breaking" : "additive", at, `no longer ${gone.map(show).join(", ")}`)
        if (had && has && added.length > 0) note(side === "request" ? "additive" : "notice", at, `also ${added.map(show).join(", ")}`)
      }
      for (const limit of LIMITS) if (show(from[limit]) !== show(to[limit])) note(side === "request" && to[limit] !== undefined ? "breaking" : "notice", at, `${limit} was ${show(from[limit])} and is ${show(to[limit])}`)

      for (const name of Object.keys(from.properties ?? {})) {
        const next = to.properties?.[name]
        const field = `${at}.${name}`
        if (!next) note("breaking", field, "is gone")
        else {
          const [was, is] = [from.required?.includes(name) ?? false, to.required?.includes(name) ?? false]
          if (was !== is) note((side === "request") === was ? "additive" : "breaking", field, is ? "is required now" : "is optional now")
          compareSchemas(from.properties![name], next, side, field, path)
        }
      }
      for (const name of Object.keys(to.properties ?? {})) {
        if (from.properties?.[name]) continue
        const isRequired = to.required?.includes(name) ?? false
        note(side === "request" && isRequired ? "breaking" : "additive", `${at}.${name}`, `is new${side === "request" ? (isRequired ? " and required" : " and optional") : ""}`)
      }
      if (from.items || to.items) compareSchemas(from.items, to.items, side, `${at}[]`, path)
      const more = ({ additionalProperties }: Schema) => (typeof additionalProperties === "object" ? additionalProperties : undefined)
      if (more(from) || more(to)) compareSchemas(more(from), more(to), side, `${at}.*`, path)
      for (const union of ["anyOf", "oneOf", "allOf"] as const) {
        const [some, others] = [from[union] ?? [], to[union] ?? []]
        // A member of a union is found again by what tells it apart, or else by its place.
        const nameOf = (document: Document, member: Schema, index: number) => {
          const constants = Object.entries(resolved(document, member)?.properties ?? {}).flatMap(([name, value]) => { const known = resolved(document, value); return known?.const === undefined ? [] : [`${name}=${show(known.const)}`] })
          return constants.length > 0 ? constants.join(" ") : String(index)
        }
        const known = new Map(others.map((member, index) => [nameOf(later, member, index), member]))
        some.forEach((member, index) => {
          const name = nameOf(earlier, member, index)
          const next = known.get(name)
          if (next) compareSchemas(member, next, side, some.length > 1 ? `${at}<${name}>` : at, path)
          else note(side === "request" ? "breaking" : "additive", `${at}<${name}>`, "is no longer one of the kinds")
          known.delete(name)
        })
        for (const name of known.keys()) note(side === "request" ? "additive" : "notice", `${at}<${name}>`, "is a new kind")
      }
    }
  }
  return { rows, differences }
}

function resolved(document: Document, schema: Schema | undefined): Schema | undefined {
  let found = schema
  while (found?.$ref !== undefined) found = document.components?.schemas?.[found.$ref.split("/").at(-1)!]
  return found
}

if (import.meta.main) {
  const [earlier, later] = process.argv.slice(2).filter(argument => !argument.startsWith("--"))
  if (!earlier || !later) throw new Error("Usage: bun scripts/compare-openapi.ts <earlier.json> <later.json> [--json]")
  const { rows, differences } = compareDocuments(await Bun.file(earlier).json(), await Bun.file(later).json())
  if (process.argv.includes("--json")) console.log(JSON.stringify({ rows, differences }, null, 2))
  else {
    const count = (from: string, to: string) => rows.filter(row => (from === "*" ? row.earlier !== "absent" : row.earlier === from) && (to === "*" || row.later === to)).length
    console.log(`earlier: ${count("*", "*")} operations. implemented before and now: ${count("implemented", "implemented")}. planned → implemented: ${count("planned", "implemented")}. still planned: ${count("planned", "planned")}. gone: ${count("*", "absent")}. new: ${count("absent", "implemented")}`)
    for (const weight of ["breaking", "notice"] as const)
      for (const { operationId, at, what } of differences.filter(each => each.weight === weight)) console.log(`${weight}: ${operationId}: ${at} ${what}`)
    console.log(`${differences.filter(({ weight }) => weight === "additive").length} additive differences`)
  }
  process.exitCode = differences.some(({ weight }) => weight === "breaking") ? 1 : 0
}
