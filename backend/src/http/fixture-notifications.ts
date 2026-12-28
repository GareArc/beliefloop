import { ApiError, ApiErrorCode, type Handlers, type Notification, type NOTIFICATION_OPERATIONS, type NotificationCounts, NotificationKind, type NotificationPreferences, type Preferences, type SavedFilter } from "@beliefloop/contracts/http"
import { EXAMPLES, INBOXES } from "@beliefloop/contracts/http/examples"

type Personal = { inbox: Notification[]; inApp: NotificationPreferences["inApp"]; preferences: Preferences; filters: SavedFilter[] }

const notFound = () => new ApiError(ApiErrorCode.NotFound, "The fixture has no such record")
const invalid = (message: string) => new ApiError(ApiErrorCode.InvalidInput, message)

// What belongs to one member alone, kept for each of them until the server stops. Reading a notification changes no Ticket.
// Nothing makes a new one here.
export function createFixtureNotifications(now: () => number): Handlers<typeof NOTIFICATION_OPERATIONS> {
  const known = new Map<string, Personal>()
  function of(viewerId: string): Personal {
    const first: Personal = {
      inbox: INBOXES[viewerId] ?? [],
      inApp: EXAMPLES.getNotificationPreferences.response.inApp,
      preferences: EXAMPLES.getPreferences.response,
      filters: viewerId === "alex" ? EXAMPLES.listSavedFilters.response.filters : [],
    }
    const personal = known.get(viewerId) ?? first
    known.set(viewerId, personal)
    return personal
  }
  const present = () => new Date(now()).toISOString()
  let saved = EXAMPLES.listSavedFilters.response.filters.length

  function countsOf({ inbox }: Personal): NotificationCounts {
    const unread = inbox.filter(({ isRead }) => !isRead)
    const count = (kind: NotificationKind) => [kind, unread.filter(notification => notification.kind === kind).length]
    return { unread: unread.length, byKind: Object.fromEntries(Object.values(NotificationKind).map(count)) as NotificationCounts["byKind"] }
  }
  function requireFreeName({ filters }: Personal, { id, name, query }: Pick<SavedFilter, "id" | "name" | "query">) {
    const isTaken = filters.some(other => other.id !== id && other.query.list === query.list && other.name.toLowerCase() === name.toLowerCase())
    if (isTaken) throw new ApiError(ApiErrorCode.Conflict, "Another saved filter of this list has this name")
  }

  return {
    async listNotifications({ query: { unread, kind, limit, offset }, viewerId }) {
      const items = of(viewerId).inbox.filter(notification => (unread === undefined || notification.isRead !== unread) && (!kind || notification.kind === kind))
      return { items: items.slice(offset, offset + limit), total: items.length, limit, offset, asOf: present() }
    },
    countUnreadNotifications: async ({ viewerId }) => countsOf(of(viewerId)),
    async markNotificationRead({ params: { notificationId }, body: { read }, viewerId }) {
      const personal = of(viewerId)
      const marked = personal.inbox.find(({ id }) => id === notificationId)
      if (!marked) throw notFound()
      personal.inbox = personal.inbox.map(notification => (notification === marked ? { ...marked, isRead: read } : notification))
      return { ...marked, isRead: read }
    },
    async markAllNotificationsRead({ body: { before }, viewerId }) {
      if (before > present()) throw invalid("`before` is in the future")
      const personal = of(viewerId)
      const isMeant = ({ at, isRead }: Notification) => !isRead && at < before
      const marked = personal.inbox.filter(isMeant).length
      personal.inbox = personal.inbox.map(notification => (isMeant(notification) ? { ...notification, isRead: true } : notification))
      return { marked, counts: countsOf(personal) }
    },

    getNotificationPreferences: async ({ viewerId }) => ({ inApp: of(viewerId).inApp }),
    async updateNotificationPreferences({ body, viewerId }) {
      const personal = of(viewerId)
      personal.inApp = { ...personal.inApp, ...body.inApp }
      return { inApp: personal.inApp }
    },
    getPreferences: async ({ viewerId }) => of(viewerId).preferences,
    async updatePreferences({ body, viewerId }) {
      const personal = of(viewerId)
      personal.preferences = { ...personal.preferences, ...body }
      return personal.preferences
    },

    async listSavedFilters({ query: { list }, viewerId }) {
      const filters = of(viewerId).filters.filter(({ query }) => !list || query.list === list)
      return { filters: filters.toSorted((a, b) => a.name.localeCompare(b.name)) }
    },
    async createSavedFilter({ body, viewerId }) {
      const personal = of(viewerId)
      const filter: SavedFilter = { id: `filter-${saved + 1}`, ...body, createdAt: present(), updatedAt: present() }
      requireFreeName(personal, filter)
      saved++
      personal.filters = [...personal.filters, filter]
      return filter
    },
    async updateSavedFilter({ params: { filterId }, body, viewerId }) {
      const personal = of(viewerId)
      const filter = personal.filters.find(({ id }) => id === filterId)
      if (!filter) throw notFound()
      if (body.query && body.query.list !== filter.query.list) throw invalid(`This filter belongs to the list ${filter.query.list}`)
      const changed: SavedFilter = { ...filter, ...body, updatedAt: present() }
      requireFreeName(personal, changed)
      personal.filters = personal.filters.map(other => (other === filter ? changed : other))
      return changed
    },
    async deleteSavedFilter({ params: { filterId }, viewerId }) {
      const personal = of(viewerId)
      if (!personal.filters.some(({ id }) => id === filterId)) throw notFound()
      personal.filters = personal.filters.filter(({ id }) => id !== filterId)
      return { deleted: filterId }
    },
  }
}
