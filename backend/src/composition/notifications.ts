import { admissionFailure, shownFailure } from "../application/failures"
import { createNotificationHandlers } from "../application/notifications"
import { createNotificationStore } from "../infrastructure/postgres/notification-store"
import { nameOf } from "../modules/members"
import { createNotifications, type Recipient } from "../modules/notifications"
import { tellMembers } from "./background"
import type { Cognition } from "./cognition"
import type { Identified } from "./identity"
import type { Foundation } from "./platform"

export type NotificationParts = Pick<Foundation, "clock" | "log" | "database" | "core"> & Pick<Cognition, "topics"> & Pick<Identified, "people" | "members">

// The personal inbox (#116). It reads what the others recorded, and none of them knows of it. It starts nothing.
export function createNotificationService({ clock, log, database, core, topics, people, members }: NotificationParts) {
  async function recipients(): Promise<Recipient[]> {
    if (members) return (await members.list()).flatMap(account => (account.isActive ? [{ id: account.id, name: nameOf(account), isAdmin: account.role === "admin", since: account.firstSignedInAt }] : []))
    return (await people.directory()).members.map(({ id, name, role }) => ({ id, name, isAdmin: role === "admin", since: null }))
  }
  const notifications = createNotifications({ store: createNotificationStore(database), recipients, topicsOf: topics.activeOf, beliefs: core, failureOf: admissionFailure, shown: failure => shownFailure(failure)!, clock, log })
  return { notifications, deliveries: tellMembers(notifications, clock, log), handlers: createNotificationHandlers(notifications) }
}
