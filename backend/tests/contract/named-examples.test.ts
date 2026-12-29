import { expect, test } from "bun:test"
import { AnswerKind, API_OPERATIONS, type ApiErrorCode, type ApiOperations, ApiFailure, errorsOf, eventText } from "@beliefloop/contracts/http"
import { NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"
import document from "@beliefloop/api/openapi.json"

type Media = { example?: unknown; examples?: Record<string, { value: unknown }> }
type Documented = { operationId: string; responses: Record<string, { content: { "application/json": Media; "text/event-stream"?: Media } }> }
const documented = Object.values(document.paths).flatMap(methods => Object.values(methods as unknown as Record<string, Documented>))
const names = Object.keys(NAMED_EXAMPLES) as (keyof ApiOperations)[]

test.each(names)("%s: its named examples are valid, belong to declared answers and stand in the document", name => {
  const { responses = {}, failures = {} } = NAMED_EXAMPLES[name]!
  const definition = API_OPERATIONS[name]
  const operation = documented.find(({ operationId }) => operationId === name)!
  const media = (status: number) => operation.responses[status]!.content["application/json"]
  // Of an operation that answers with events, an example is all of them, and the document has the text of the stream.
  const isStream = definition.answers === AnswerKind.Events
  for (const [example, { value }] of Object.entries(responses)) {
    if (isStream) {
      const events = value as { type: string }[]
      for (const event of events) expect(definition.response.safeParse(event).error?.issues, example).toBeUndefined()
      expect(operation.responses[200]!.content["text/event-stream"]!.examples![example]!.value).toBe(events.map(eventText).join(""))
      continue
    }
    expect(definition.response.safeParse(value).error?.issues, example).toBeUndefined()
    expect(media(200).examples![example]!.value).toEqual(value)
  }
  const status = { invalid_input: 400, not_found: 404, conflict: 409, unsupported: 422, unavailable: 503 } as Record<ApiErrorCode, number>
  for (const [code, examples] of Object.entries(failures) as [ApiErrorCode, Record<string, string>][]) {
    expect(errorsOf(definition)).toContain(code)
    for (const [example, message] of Object.entries(examples)) {
      expect(ApiFailure.parse(media(status[code]).examples![example]!.value).error).toMatchObject({ code, message })
    }
  }
})
