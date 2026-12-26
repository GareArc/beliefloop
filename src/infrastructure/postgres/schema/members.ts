import { sql } from "drizzle-orm"
import { foreignKey, index, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { Id } from "../../../../contracts"
import type { MemberRole } from "../../../modules/members"
import { exactText, instant } from "../columns"

// One account per Google identity. `issuer` and `subject` never change. No row is ever deleted, because records name
// members. Preset members, whom a fixture, a replay or a demonstration uses without a sign-in, have no row.
export const members = pgTable(
  "members",
  {
    id: exactText().$type<Id>().primaryKey(),
    issuer: exactText().notNull(),
    subject: exactText().notNull(),
    email: exactText().notNull(),
    googleName: exactText("google_name").notNull(),
    avatarUrl: exactText("avatar_url"),
    displayName: exactText("display_name"),
    title: exactText(),
    role: exactText().$type<MemberRole>().notNull(),
    // Null while the account is active.
    disabledAt: instant("disabled_at"),
    firstSignedInAt: instant("first_signed_in_at").notNull(),
    lastSignedInAt: instant("last_signed_in_at").notNull(),
  },
  table => [unique("members_identity_unique").on(table.issuer, table.subject)],
)

// `id` is a keyed hash of the token in the cookie. `public_id` names the session to its member and opens nothing. Ending a
// session deletes its row.
export const memberSessions = pgTable(
  "member_sessions",
  {
    id: exactText().primaryKey(),
    publicId: exactText("public_id").$type<Id>().notNull().default(sql`gen_random_uuid()::text`),
    memberId: exactText("member_id").$type<Id>().notNull(),
    createdAt: instant("created_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  table => [
    foreignKey({ name: "member_sessions_member_fk", columns: [table.memberId], foreignColumns: [members.id] }),
    index("member_sessions_member_index").on(table.memberId),
    unique("member_sessions_public_unique").on(table.publicId),
  ],
)

// A group sorts people and nothing else. No Belief, Ticket, source or permission belongs to one.
export const groups = pgTable(
  "groups",
  {
    id: exactText().$type<Id>().primaryKey(),
    name: exactText().notNull(),
    // The name as it is compared, so that two groups cannot differ in case alone.
    key: exactText().notNull(),
    description: exactText(),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
  },
  table => [unique("groups_key_unique").on(table.key)],
)

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: exactText("group_id").$type<Id>().notNull(),
    memberId: exactText("member_id").$type<Id>().notNull(),
    addedAt: instant("added_at").notNull(),
  },
  table => [
    primaryKey({ name: "group_members_pk", columns: [table.groupId, table.memberId] }),
    foreignKey({ name: "group_members_group_fk", columns: [table.groupId], foreignColumns: [groups.id] }).onDelete("cascade"),
    foreignKey({ name: "group_members_member_fk", columns: [table.memberId], foreignColumns: [members.id] }),
    index("group_members_member_index").on(table.memberId),
  ],
)

// A way of signing in that is prepared and not in use yet: the first one of an installation, one that an operator recovers
// with, or one that an Admin replaces the present one with. It becomes the `sign_in` settings only when somebody signed in
// with it. No column holds a code, a cookie or a client secret that could be read.
export const signInChanges = pgTable(
  "sign_in_changes",
  {
    id: exactText().$type<Id>().primaryKey(),
    purpose: exactText().$type<"bootstrap" | "recovery" | "replacement">().notNull(),
    createdAt: instant("created_at").notNull(),
    // The Admin who prepares a replacement. Null for the two that begin with a code from the command line.
    createdBy: exactText("created_by").$type<Id>(),
    // A keyed hash of the code, which can be redeemed once before it expires.
    codeHash: exactText("code_hash"),
    codeExpiresAt: instant("code_expires_at"),
    // A keyed hash of the cookie of the one browser that redeemed the code.
    claimHash: exactText("claim_hash"),
    // Everything about this change ends here, whatever step it reached.
    expiresAt: instant("expires_at").notNull(),
    // Sealed: the client, its secret, the domain and the first Admin.
    candidate: exactText(),
    // When it was used, replaced by a later one or given up. An ended one admits nobody.
    endedAt: instant("ended_at"),
    outcome: exactText().$type<"activated" | "superseded" | "cancelled">(),
  },
  table => [unique("sign_in_changes_code_unique").on(table.codeHash), unique("sign_in_changes_claim_unique").on(table.claimHash)],
)
