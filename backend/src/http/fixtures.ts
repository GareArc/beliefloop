import { AnswerKind, API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, type Handlers } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

async function* eventsOf<T>(events: T[]) {
  yield* events
}

// Answers every operation with its example and changes nothing. A path that names another record is not found.
export const fixtureHandlers = Object.fromEntries(
  Object.keys(API_OPERATIONS).map(name => {
    const { params, response } = EXAMPLES[name as keyof ApiOperations]
    const { params: schema, answers } = API_OPERATIONS[name as keyof ApiOperations]
    const expected = schema.parse(params ?? {})
    return [
      name,
      async (input: { params: unknown }) => {
        if (JSON.stringify(input.params) !== JSON.stringify(expected)) {
          throw new ApiError(ApiErrorCode.NotFound, "The fixture has only the record of its example")
        }
        return answers === AnswerKind.Events ? eventsOf(response as object[]) : response
      },
    ]
  }),
) as unknown as Handlers<ApiOperations>
