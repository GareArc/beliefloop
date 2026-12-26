import { API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, type Handlers } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"

// Answers every operation with its example and changes nothing. A path that names another record is not found.
export const fixtureHandlers = Object.fromEntries(
  Object.keys(API_OPERATIONS).map(name => {
    const { params, response } = EXAMPLES[name as keyof ApiOperations]
    const expected = API_OPERATIONS[name as keyof ApiOperations].params.parse(params ?? {})
    return [
      name,
      async (input: { params: unknown }) => {
        if (JSON.stringify(input.params) !== JSON.stringify(expected)) {
          throw new ApiError(ApiErrorCode.NotFound, "The fixture has only the record of its example")
        }
        return response
      },
    ]
  }),
) as unknown as Handlers<ApiOperations>
