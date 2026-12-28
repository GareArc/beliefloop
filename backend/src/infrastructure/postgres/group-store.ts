import { and, eq } from "drizzle-orm"
import type { GroupStore, GroupWithMembers } from "../../modules/members"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { groupMembers, groups, members } from "../../../db/core/schema/members"

const NAME_UNIQUE = "groups_key_unique"

export function createGroupStore({ db, transaction }: Pick<Database, "db" | "transaction">): GroupStore {
  return {
    async list() {
      const { id, name, description } = groups
      const rows = await translated(() => db.select({ id, name, description, memberId: groupMembers.memberId }).from(groups).leftJoin(groupMembers, eq(groupMembers.groupId, groups.id)))
      const found = new Map<string, GroupWithMembers>()
      for (const { memberId, ...group } of rows) {
        const known = found.get(group.id) ?? { ...group, memberIds: [] }
        if (memberId !== null) known.memberIds.push(memberId)
        found.set(group.id, known)
      }
      return [...found.values()]
    },
    ofMember: memberId =>
      translated(() => db.select({ id: groups.id, name: groups.name }).from(groupMembers).innerJoin(groups, eq(groups.id, groupMembers.groupId)).where(eq(groupMembers.memberId, memberId))),

    async add(group, at) {
      const added = await translated(() => db.insert(groups).values({ ...group, createdAt: at, updatedAt: at }).onConflictDoNothing({ target: groups.key }).returning({ id: groups.id }))
      return added.length === 1
    },
    async update(id, change, at) {
      try {
        const updated = await translated(() => db.update(groups).set({ ...change, updatedAt: at }).where(eq(groups.id, id)).returning({ id: groups.id }))
        return updated.length === 1 ? "done" : "not_found"
      } catch (error) {
        if (error instanceof DatabaseError && error.constraint === NAME_UNIQUE) return "name_taken"
        throw error
      }
    },
    remove: async id => (await translated(() => db.delete(groups).where(eq(groups.id, id)).returning({ id: groups.id }))).length === 1,

    setMember: (groupId, memberId, addedAt) =>
      transaction(async queries => {
        // The lock keeps the group until the commit, so that a deletion comes before all of this or after it.
        const [group] = await queries.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId)).for("key share")
        if (!group) return "no_group"
        const [member] = await queries.select({ id: members.id }).from(members).where(eq(members.id, memberId))
        if (!member) return "no_member"
        if (addedAt === null) await queries.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.memberId, memberId)))
        else await queries.insert(groupMembers).values({ groupId, memberId, addedAt }).onConflictDoNothing()
        return "done"
      }),
  }
}
