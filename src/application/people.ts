import type { Id } from "../../contracts"
import type { Directory, Member } from "../../contracts/http"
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
