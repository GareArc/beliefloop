import type { Id } from "../../contracts"
import type { Directory, Member } from "../../contracts/http"
import { type Account, type Members, nameOf } from "../modules/members"
import type { Directory as Preset } from "../shared/workspace"

// Who can be shown, mentioned and filtered by. A deployment answers from its accounts, a simulated identity from the
// preset members.
export interface People {
  // Null if no account has this ID.
  find(id: Id): Promise<Member | null>
  directory(): Promise<Directory>
}

export function presetPeople({ members, groups }: Preset): People {
  const all = members.map(({ isAdmin, ...member }): Member => ({ ...member, email: null, avatarUrl: null, role: isAdmin ? "admin" : "member", isActive: true }))
  return {
    find: async id => all.find(member => member.id === id) ?? null,
    directory: async () => ({ members: all, historical: [], groups }),
  }
}

// Nobody assigns an account to a group yet, so it has none.
export const memberOf = (account: Account): Member => {
  const { id, title, email, avatarUrl, role, isActive } = account
  return { id, name: nameOf(account), title, email, avatarUrl, role, isActive, groupIds: [] }
}

export type MemberPeoplePorts = {
  members: Pick<Members, "find" | "list">
  // Everybody whom the stored discussions and resolutions name.
  participants(): Promise<Id[]>
  preset: Preset
}

// The accounts. An ID that only the records know is shown as it is, with its name from workspace.yaml if that has one. No
// account ever takes over such an ID, whatever name or address a person has.
export function memberPeople({ members, participants, preset }: MemberPeoplePorts): People {
  return {
    async find(id) {
      const account = await members.find(id)
      return account && memberOf(account)
    },
    async directory() {
      const [accounts, named] = await Promise.all([members.list(), participants()])
      const known = new Set(accounts.map(({ id }) => id))
      const historical = named.filter(id => !known.has(id)).map(id => ({ id, name: preset.memberOf(id)?.name ?? id }))
      return { members: accounts.map(memberOf), historical: historical.toSorted((a, b) => a.name.localeCompare(b.name)), groups: preset.groups }
    },
  }
}
