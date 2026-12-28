import { ApiError, ApiErrorCode, type Handlers, type NOTIFICATION_OPERATIONS, type SavedFilter, type SavedQuery } from "@beliefloop/contracts/http"
import { type FilterResult, FilterStatus, MAX_FILTERS, type Personal } from "../modules/personal"

type PersonalOperations = Pick<typeof NOTIFICATION_OPERATIONS, "getPreferences" | "updatePreferences" | "listSavedFilters" | "createSavedFilter" | "updateSavedFilter" | "deleteSavedFilter">

// The same answer whether it is gone or belongs to somebody else.
const noFilter = () => new ApiError(ApiErrorCode.NotFound, "You have no such saved filter")

function saved(result: FilterResult<SavedQuery>): SavedFilter {
  switch (result.status) {
    case FilterStatus.Done:
      return result.filter
    case FilterStatus.NotFound:
      throw noFilter()
    case FilterStatus.NameTaken:
      throw new ApiError(ApiErrorCode.Conflict, "Another saved filter of this list has this name")
    case FilterStatus.TooMany:
      throw new ApiError(ApiErrorCode.Conflict, `You have ${MAX_FILTERS} saved filters. Delete one first`)
    case FilterStatus.OtherList:
      throw new ApiError(ApiErrorCode.InvalidInput, `This filter belongs to the list ${result.list}`)
  }
}

// The preferences and the saved filters of the member of the session.
export function createPersonalHandlers(personal: Personal<SavedQuery>): Handlers<PersonalOperations> {
  return {
    getPreferences: ({ viewerId }) => personal.preferences(viewerId),
    updatePreferences: ({ body, viewerId }) => personal.setPreferences(viewerId, body),

    listSavedFilters: async ({ query: { list }, viewerId }) => ({ filters: await personal.filters(viewerId, list ?? null) }),
    createSavedFilter: async ({ body, viewerId }) => saved(await personal.saveFilter(viewerId, body)),
    updateSavedFilter: async ({ params: { filterId }, body, viewerId }) => saved(await personal.changeFilter(viewerId, filterId, body)),
    async deleteSavedFilter({ params: { filterId }, viewerId }) {
      if (!(await personal.removeFilter(viewerId, filterId))) throw noFilter()
      return { deleted: filterId }
    },
  }
}
