import { bigint, boolean, foreignKey, index, integer, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { Id, OperationFailure } from "@beliefloop/contracts"
import type { AccessStatus, Backfill, DeliveryState, DocumentFormat } from "../../../src/modules/sources"
import { exactText, instant, jsonb } from "../../columns"

// `next_sync_at` is when the listing may be read: when a sync is due, or when the lease of its present `claim` runs out.
// Nothing of the repository is read before `paused_until`.
export const intakeRepositories = pgTable("intake_repositories", {
  repository: exactText().primaryKey(),
  enabled: boolean().notNull(),
  // Whether the listing is read again and again. Without it only an unfinished backfill reads it.
  continuousSync: boolean("continuous_sync").notNull().default(true),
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
  // How often it was disabled or archived. An import that began before the last time gives no permission to run.
  timesHeld: integer("times_held").notNull().default(0),
})

// One reading of the listing of a repository, whether it came to its end or not. Only the last ones of each are kept.
export const intakeSyncs = pgTable(
  "intake_syncs",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repository: exactText().notNull(),
    kind: exactText().$type<"sync" | "backfill">().notNull(),
    startedAt: instant("started_at").notNull(),
    endedAt: instant("ended_at").notNull(),
    // How many merged pull requests were new.
    found: integer().notNull(),
    // Null if it came to its end.
    failure: jsonb().$type<OperationFailure>(),
  },
  table => [
    foreignKey({ name: "intake_syncs_repository_fk", columns: [table.repository], foreignColumns: [intakeRepositories.repository] }),
    index("intake_syncs_repository_index").on(table.repository, table.id),
  ],
)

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
    // When a person asked for this one alone, for the first time.
    requestedAt: instant("requested_at"),
    // Whether somebody asked for it since its repository was last disabled or archived. Then it is processed although the
    // repository is disabled. Disabling and archiving take it back, in the order in which the database sees them.
    runsWhileDisabled: boolean("runs_while_disabled").notNull().default(false),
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
