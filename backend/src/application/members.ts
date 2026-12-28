import type { Id } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type Handlers, type MEMBER_OPERATIONS, type Member, type MemberRow, MemberRole, MemberSort, MemberStatus, type Principal, type Profile } from "@beliefloop/contracts/http"
import { type Account, ChangeStatus, type Members } from "../modules/members"
import { unauthenticated } from "./identity"
import { matcherOf } from "./matching"
import type { People } from "./people"

export type MemberServicePorts = {
  people: People
  // Null with a simulated identity: its preset members can be read and not changed.
  members: Pick<Members, "find" | "list" | "updateProfile" | "update"> | null
}

// The account can be gone or disabled since the request was let in.
function present<T>(value: T | null): T {
  if (value === null) throw unauthenticated()
  return value
}

const simulated = () => new ApiError(ApiErrorCode.Unsupported, "The members of this server are simulated and cannot be changed")
const noMember = () => new ApiError(ApiErrorCode.NotFound, "There is no such member")

const byName = (one: Member, other: Member) => one.name.localeCompare(other.name) || (one.id < other.id ? -1 : 1)
const ORDER: Record<MemberSort, (one: MemberRow, other: MemberRow) => number> = {
  name: byName,
  role: (one, other) => Number(other.role === MemberRole.Admin) - Number(one.role === MemberRole.Admin) || byName(one, other),
  last_sign_in: (one, other) => (other.signIns?.lastAt ?? "").localeCompare(one.signIns?.lastAt ?? "") || byName(one, other),
}

export function createMemberHandlers({ people, members }: MemberServicePorts): Handlers<typeof MEMBER_OPERATIONS> {
  async function profileOf(account: Account): Promise<Profile> {
    const { id, googleName, displayName, firstSignedInAt, lastSignedInAt } = account
    return { member: present(await people.find(id)), googleName, displayName, firstSignedInAt, lastSignedInAt }
  }
  async function simulatedProfile(id: Id): Promise<Profile> {
    return { member: present(await people.find(id)), googleName: null, displayName: null, firstSignedInAt: null, lastSignedInAt: null }
  }

  const signInsOf = (account: Account | null | undefined, { memberId, role }: Principal): MemberRow["signIns"] =>
    account && (role === MemberRole.Admin || account.id === memberId) ? { firstAt: account.firstSignedInAt, lastAt: account.lastSignedInAt } : null

  return {
    listMembers: () => people.directory(),

    async searchMembers({ query: { text, role, status, group, sort, limit, offset }, principal }) {
      if (sort === MemberSort.LastSignIn && principal.role !== MemberRole.Admin) throw new ApiError(ApiErrorCode.Forbidden, "Only an Admin sees when a member signed in")
      const [directory, accounts] = await Promise.all([people.directory(), members?.list() ?? []])
      const accountOf = new Map(accounts.map(account => [account.id, account]))
      const matches = matcherOf(text)
      const rows = directory.members
        .filter(
          member =>
            matches(member.name, member.email, member.title) &&
            (role === undefined || member.role === role) &&
            (status === undefined || member.isActive === (status === MemberStatus.Active)) &&
            (group === undefined || member.groupIds.includes(group)),
        )
        .map(member => ({ ...member, signIns: signInsOf(accountOf.get(member.id), principal) }))
        .toSorted(ORDER[sort])
      return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset }
    },

    async getMember({ params: { memberId }, principal }) {
      const [{ members: everybody, groups }, account] = await Promise.all([people.directory(), members?.find(memberId) ?? null])
      const member = everybody.find(({ id }) => id === memberId)
      if (!member) throw noMember()
      return { ...member, signIns: signInsOf(account, principal), groups: groups.filter(({ id }) => member.groupIds.includes(id)) }
    },

    getProfile: async ({ viewerId }) => (members ? profileOf(present(await members.find(viewerId))) : simulatedProfile(viewerId)),

    async updateProfile({ body, viewerId }) {
      if (!members) throw simulated()
      return profileOf(present(await members.updateProfile(viewerId, body)))
    },

    async updateMember({ params: { memberId }, body, viewerId }) {
      if (!members) throw simulated()
      const { status } = await members.update(viewerId, memberId, body)
      if (status === ChangeStatus.NotFound) throw noMember()
      if (status === ChangeStatus.NotAllowed) throw new ApiError(ApiErrorCode.Forbidden, "Only an Admin may do this")
      if (status === ChangeStatus.LastAdmin) throw new ApiError(ApiErrorCode.Conflict, "This is the last active Admin. Make another member an Admin first")
      const changed = await people.find(memberId)
      if (!changed) throw noMember()
      return changed
    },
  }
}
