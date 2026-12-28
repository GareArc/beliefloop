import { ApiError, ApiErrorCode, type LiveHandlers, MemberRole, type Notification, type NOTIFICATION_OPERATIONS, type Principal } from "@beliefloop/contracts/http"
import type { Notifications, ShownNotice } from "../modules/notifications"

// The role is that of this request, so what only an Admin may see is gone for somebody who is none any more.
const personOf = ({ memberId, role }: Principal) => ({ id: memberId, isAdmin: role === MemberRole.Admin })
const toNotification = ({ target, canOpen, ...notice }: ShownNotice): Notification => ({ ...notice, target: { ...target, canOpen } })

type Inbox = Pick<LiveHandlers<typeof NOTIFICATION_OPERATIONS>, "listNotifications" | "countUnreadNotifications" | "markNotificationRead" | "markAllNotificationsRead" | "getNotificationPreferences" | "updateNotificationPreferences">

// The personal inbox over HTTP. Everything is about the member of the session, and nothing takes the ID of another.
export function createNotificationHandlers(notifications: Omit<Notifications, "deliver">): Inbox {
  return {
    async listNotifications({ query: { limit, offset, ...filters }, principal }) {
      const { notices, ...page } = await notifications.list(personOf(principal), { ...filters, limit, offset })
      return { items: notices.map(toNotification), ...page, limit, offset }
    },
    countUnreadNotifications: ({ principal }) => notifications.count(personOf(principal)),
    async markNotificationRead({ params: { notificationId }, body: { read }, principal }) {
      const marked = await notifications.mark(personOf(principal), notificationId, read)
      if (!marked) throw new ApiError(ApiErrorCode.NotFound, "There is no such notification")
      return toNotification(marked)
    },
    async markAllNotificationsRead({ body: { before }, principal }) {
      const person = personOf(principal)
      return { marked: await notifications.markAll(person, before), counts: await notifications.count(person) }
    },
    getNotificationPreferences: async ({ viewerId }) => ({ inApp: await notifications.preferences(viewerId) }),
    updateNotificationPreferences: async ({ body: { inApp }, viewerId }) => ({ inApp: await notifications.setPreferences(viewerId, inApp) }),
  }
}
