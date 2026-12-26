import type { Id } from "../../../contracts"
import type { Clock } from "../../shared/clock"
import { type Group, type GroupStore, type GroupWithMembers, MembershipStatus } from "./ports"

export const GroupStatus = { Done: "done", NotFound: "not_found", NameTaken: "name_taken" } as const
export type GroupResult = { status: "done"; id: Id } | { status: "not_found" | "name_taken" }

// Groups sort people for people. Nothing else in the product reads them.
export type Groups = {
  // By name, with the members of each.
  list(): Promise<GroupWithMembers[]>
  // The groups of one member, by name.
  idsOf(memberId: Id): Promise<Id[]>
  create(content: Pick<Group, "name" | "description">): Promise<GroupResult>
  // What is left out stays.
  update(id: Id, change: Partial<Pick<Group, "name" | "description">>): Promise<GroupResult>
  // False if there is no such group.
  remove(id: Id): Promise<boolean>
  // Both can be repeated. A disabled account can be in a group too.
  addMember(id: Id, memberId: Id): Promise<MembershipStatus>
  removeMember(id: Id, memberId: Id): Promise<MembershipStatus>
}

// Two names are the same if they differ only in case, in the width of a letter or in the spaces between words.
const keyOf = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()
const byName = (one: Pick<Group, "id" | "name">, other: Pick<Group, "id" | "name">) => one.name.localeCompare(other.name) || (one.id < other.id ? -1 : 1)

export function createGroups({ store, clock }: { store: GroupStore; clock: Clock }): Groups {
  const now = () => clock.now().toISOString()

  return {
    list: async () => (await store.list()).toSorted(byName),
    idsOf: async memberId => (await store.ofMember(memberId)).toSorted(byName).map(({ id }) => id),

    async create({ name, description }) {
      const id = `group-${crypto.randomUUID()}`
      return (await store.add({ id, name, description, key: keyOf(name) }, now())) ? { status: GroupStatus.Done, id } : { status: GroupStatus.NameTaken }
    },
    async update(id, { name, description }) {
      const status = await store.update(id, { description, ...(name !== undefined && { name, key: keyOf(name) }) }, now())
      return status === GroupStatus.Done ? { status, id } : { status }
    },
    remove: id => store.remove(id),
    addMember: (id, memberId) => store.setMember(id, memberId, now()),
    removeMember: (id, memberId) => store.setMember(id, memberId, null),
  }
}
