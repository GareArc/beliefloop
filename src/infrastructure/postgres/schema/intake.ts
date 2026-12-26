import { boolean, foreignKey, integer, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { Id, OperationFailure } from "../../../../contracts"
import type { AccessStatus, Backfill, DeliveryState, DocumentFormat } from "../../../modules/sources"
import { exactText, instant, jsonb } from "../columns"

// `next_sync_at` is when the listing may be read: when a sync is due, or when the lease of its present `claim` runs out.
// Nothing of the repository is read before `paused_until`.
export const intakeRepositories = pgTable("intake_repositories", {
  repository: exactText().primaryKey(),
  enabled: boolean().notNull(),
  accessStatus: exactText("access_status").$type<AccessStatus>().notNull(),
  accessCheckedAt: instant("access_checked_at"),
  collectFrom: instant("collect_from").notNull(),
  syncedTo: instant("synced_to").notNull(),
  lastSyncedAt: instant("last_synced_at"),
  nextSyncAt: instant("next_sync_at").notNull(),
  pausedUntil: instant("paused_until"),
  claim: exactText().$type<Id>(),
  failure: jsonb().$type<OperationFailure>(),
  backfill: jsonb().$type<Backfill>(),
  // Null while it is shown. An archived repository is disabled, and everything that it brought in stays.
  archivedAt: instant("archived_at"),
})

// The processing of one pull request or one document version. `claimable_at` is when a pending one may be claimed: at
// once, after a retry delay, or when the lease of its present `claim` runs out.
export const intakeDeliveries = pgTable("intake_deliveries", {
  id: exactText().$type<Id>().primaryKey(),
  state: exactText().$type<DeliveryState>().notNull(),
  attempts: integer().notNull(),
  claim: exactText().$type<Id>(),
  claimableAt: instant("claimable_at").notNull(),
  operationId: exactText("operation_id").$type<Id>(),
  failure: jsonb().$type<OperationFailure>(),
  settledAt: instant("settled_at"),
})

export const intakePullRequests = pgTable(
  "intake_pull_requests",
  {
    repository: exactText().notNull(),
    number: integer().notNull(),
    deliveryId: exactText("delivery_id").$type<Id>().notNull(),
    title: exactText().notNull(),
    headRevision: exactText("head_revision").notNull(),
    mergedAt: instant("merged_at").notNull(),
    foundAt: instant("found_at").notNull(),
  },
  table => [
    primaryKey({ name: "intake_pull_requests_pk", columns: [table.repository, table.number] }),
    unique("intake_pull_requests_delivery_unique").on(table.deliveryId),
    foreignKey({ name: "intake_pull_requests_repository_fk", columns: [table.repository], foreignColumns: [intakeRepositories.repository] }),
    foreignKey({ name: "intake_pull_requests_delivery_fk", columns: [table.deliveryId], foreignColumns: [intakeDeliveries.id] }),
  ],
)

export const intakeDocuments = pgTable("intake_documents", {
  name: exactText().primaryKey(),
  guidance: boolean().notNull(),
  addedAt: instant("added_at").notNull(),
})

// The text stays here also when nothing was admitted. Only an admission stores it as a Source.
export const intakeDocumentVersions = pgTable(
  "intake_document_versions",
  {
    document: exactText().notNull(),
    version: integer().notNull(),
    deliveryId: exactText("delivery_id").$type<Id>().notNull(),
    format: exactText().$type<DocumentFormat>().notNull(),
    mediaType: exactText("media_type").notNull(),
    text: exactText().notNull(),
    contentHash: exactText("content_hash").notNull(),
    lines: integer().notNull(),
    bytes: integer().notNull(),
    coverage: exactText().notNull(),
    addedAt: instant("added_at").notNull(),
    maintainedAt: instant("maintained_at"),
  },
  table => [
    primaryKey({ name: "intake_document_versions_pk", columns: [table.document, table.version] }),
    unique("intake_document_versions_delivery_unique").on(table.deliveryId),
    foreignKey({ name: "intake_document_versions_document_fk", columns: [table.document], foreignColumns: [intakeDocuments.name] }),
    foreignKey({ name: "intake_document_versions_delivery_fk", columns: [table.deliveryId], foreignColumns: [intakeDeliveries.id] }),
  ],
)
