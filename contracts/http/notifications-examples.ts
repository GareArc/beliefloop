import type { Examples } from "./examples"
import type { Notification, NOTIFICATION_OPERATIONS, SavedFilter } from "./notifications"

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const human = (id: string) => ({ kind: "human" as const, id })
const skeptic = { kind: "skeptic" as const, id: "skeptic" }

const question = "The rule allows uploads of 50 MB, but the web gateway refuses more than 20 MB. Is the lower limit intended?"
const upload = { type: "ticket" as const, ticketId: "ticket-1", label: question, canOpen: true }
const published = { kind: "finding_published" as const, at: at(26), actor: skeptic, excerpt: null, target: upload, isRead: false }

// The inboxes of the two members, the last first. They share an event and no notification.
export const INBOXES: Readonly<Record<string, Notification[]>> = {
  alex: [
    { id: "notification-7", kind: "intake_failed", at: at(33), actor: null, excerpt: "The diff is larger than GitHub returns", target: { type: "pull_request", repository: "acme/billing", number: 7, label: "Import the old invoices", canOpen: true }, isRead: false },
    { id: "notification-6", kind: "mentioned", at: at(28), actor: human("robin"), excerpt: "The default of the proxy is 20 MB. @Alex Chen, did we ever want that?", target: upload, isRead: false },
    { ...published, id: "notification-4" },
    { id: "notification-3", kind: "pinned_topic", at: at(26), actor: skeptic, excerpt: question, target: { type: "topic", topicId: "topic-upload-limits", label: "Upload limits", canOpen: true }, isRead: true },
    { id: "notification-2", kind: "conclusion_admitted", at: at(9), actor: null, excerpt: "The mobile gateway has to accept 50 MB, like every other client.", target: { type: "belief", belief: { belief_id: "belief-answer-ticket-3", revision: 1 }, label: "Mobile gateway", canOpen: true }, isRead: true },
  ],
  robin: [
    { ...published, id: "notification-5" },
    { id: "notification-1", kind: "ticket_resolved", at: at(8), actor: human("alex"), excerpt: "The mobile gateway has to accept 50 MB, like every other client.", target: { type: "ticket", ticketId: "ticket-3", label: "The mobile gateway accepts 50 MB. Does the rule for all clients cover it?", canOpen: true }, isRead: false },
    { id: "notification-0", kind: "pinned_topic", at: at(2), actor: skeptic, excerpt: null, target: { type: "topic", topicId: "topic-nightly-exports", label: "Nightly exports", canOpen: false }, isRead: true },
  ],
}
const inbox = INBOXES.alex!
const mention = inbox[1]!

const none = { finding_published: 0, pinned_topic: 0, mentioned: 0, ticket_resolved: 0, conclusion_admitted: 0, conclusion_failed: 0, intake_failed: 0, role_changed: 0 }
const allKinds = { finding_published: true, pinned_topic: true, mentioned: true, ticket_resolved: true, conclusion_admitted: true, conclusion_failed: true, intake_failed: true, role_changed: true }

const openUploads: SavedFilter = { id: "filter-1", name: "Open uploads", query: { list: "findings", filters: { topic: "topic-upload-limits", status: "open", unread: "true" } }, createdAt: at(20), updatedAt: at(20) }
const assertions: SavedFilter = { id: "filter-2", name: "What we agreed on", query: { list: "beliefs", filters: { state: "active", kind: "asserted" } }, createdAt: at(21), updatedAt: at(21) }

export const NOTIFICATION_EXAMPLES: Pick<Examples, keyof typeof NOTIFICATION_OPERATIONS> = {
  listNotifications: { query: {}, response: { items: inbox, total: inbox.length, limit: 50, offset: 0, asOf: at(35) } },
  countUnreadNotifications: { response: { unread: 3, byKind: { ...none, finding_published: 1, mentioned: 1, intake_failed: 1 } } },
  markNotificationRead: { params: { notificationId: mention.id }, body: { read: true }, response: { ...mention, isRead: true } },
  markAllNotificationsRead: { body: { before: at(35) }, response: { marked: 3, counts: { unread: 0, byKind: none } } },
  getNotificationPreferences: { response: { inApp: allKinds } },
  updateNotificationPreferences: { body: { inApp: { pinned_topic: false } }, response: { inApp: { ...allKinds, pinned_topic: false } } },
  getPreferences: { response: { language: null, timeZone: null } },
  updatePreferences: { body: { timeZone: "Europe/Berlin" }, response: { language: null, timeZone: "Europe/Berlin" } },
  listSavedFilters: { query: {}, response: { filters: [openUploads, assertions] } },
  createSavedFilter: { body: { name: openUploads.name, query: openUploads.query }, response: openUploads },
  updateSavedFilter: { params: { filterId: openUploads.id }, body: { name: "Unread uploads" }, response: { ...openUploads, name: "Unread uploads", updatedAt: at(23) } },
  deleteSavedFilter: { params: { filterId: openUploads.id }, body: {}, response: { deleted: openUploads.id } },
}
