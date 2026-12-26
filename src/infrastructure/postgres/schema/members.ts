import { foreignKey, index, pgTable, unique } from "drizzle-orm/pg-core"
import type { Id } from "../../../../contracts"
import type { MemberRole } from "../../../modules/members"
import { exactText, instant } from "../columns"

// One account per Google identity. `issuer` and `subject` never change. No row is ever deleted, because records name
// members. The preset members from before the sign-in existed have no row.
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

// `id` is a keyed hash of the token in the cookie. Ending a session deletes its row.
export const memberSessions = pgTable(
  "member_sessions",
  {
    id: exactText().primaryKey(),
    memberId: exactText("member_id").$type<Id>().notNull(),
    createdAt: instant("created_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  table => [
    foreignKey({ name: "member_sessions_member_fk", columns: [table.memberId], foreignColumns: [members.id] }),
    index("member_sessions_member_index").on(table.memberId),
  ],
)
