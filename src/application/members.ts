import type { Id } from "../../contracts"
import { ApiError, ApiErrorCode, type Handlers, type MEMBER_OPERATIONS, type Profile } from "../../contracts/http"
import { type Account, ChangeStatus, type Members } from "../modules/members"
import { unauthenticated } from "./identity"
import { memberOf, type People } from "./people"

export type MemberServicePorts = {
  people: People
  // Null with a simulated identity: its preset members can be read and not changed.
  members: Pick<Members, "find" | "updateProfile" | "update"> | null
}

const profileOf = (account: Account): Profile => {
  const { googleName, displayName, firstSignedInAt, lastSignedInAt } = account
  return { member: memberOf(account), googleName, displayName, firstSignedInAt, lastSignedInAt }
}

// The account can be gone or disabled since the request was let in.
function present<T>(value: T | null): T {
  if (value === null) throw unauthenticated()
  return value
}

const simulated = () => new ApiError(ApiErrorCode.Unsupported, "The members of this server are simulated and cannot be changed")

export function createMemberHandlers({ people, members }: MemberServicePorts): Handlers<typeof MEMBER_OPERATIONS> {
  async function simulatedProfile(id: Id): Promise<Profile> {
    return { member: present(await people.find(id)), googleName: null, displayName: null, firstSignedInAt: null, lastSignedInAt: null }
  }

  return {
    listMembers: () => people.directory(),
    getProfile: async ({ viewerId }) => (members ? profileOf(present(await members.find(viewerId))) : simulatedProfile(viewerId)),

    async updateProfile({ body, viewerId }) {
      if (!members) throw simulated()
      return profileOf(present(await members.updateProfile(viewerId, body)))
    },

    async updateMember({ params: { memberId }, body, viewerId }) {
      if (!members) throw simulated()
      const result = await members.update(viewerId, memberId, body)
      if (result.status === ChangeStatus.Changed) return memberOf(result.account)
      if (result.status === ChangeStatus.NotFound) throw new ApiError(ApiErrorCode.NotFound, "There is no such member")
      if (result.status === ChangeStatus.NotAllowed) throw new ApiError(ApiErrorCode.Forbidden, "Only an Admin may do this")
      throw new ApiError(ApiErrorCode.Conflict, "This is the last active Admin. Make another member an Admin first")
    },
  }
}
