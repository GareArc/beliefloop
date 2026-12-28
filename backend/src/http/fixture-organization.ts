import { ApiError, ApiErrorCode, type Group, type Handlers, type MEMBER_OPERATIONS, type Member, MemberRole, type MemberRow, type ORGANIZATION_OPERATIONS, type Principal, type Profile, type WorkspaceView } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

const { Conflict, Forbidden, NotFound } = ApiErrorCode
const conflict = (message: string) => new ApiError(Conflict, message)
const page = <T>(items: T[], { limit, offset }: { limit: number; offset: number }) => ({ items: items.slice(offset, offset + limit), total: items.length, limit, offset })
const has = (text: string | undefined, ...fields: (string | null)[]) => (text?.toLowerCase().split(/\s+/) ?? []).every(word => fields.some(field => field?.toLowerCase().includes(word)))
const byName = (one: { name: string }, other: { name: string }) => one.name.localeCompare(other.name)
const isSame = (one: string, other: string) => one.toLowerCase() === other.toLowerCase()

function found<T>(record: T | undefined): T {
  if (record === undefined) throw new ApiError(NotFound, "The fixture has no such record")
  return record
}

// The two members of the examples, their groups and the Workspace. A change is there for the next request of anybody,
// with the refusals of the real server.
export function createFixtureOrganization(present: () => string) {
  const { members: known, historical, groups: initial } = EXAMPLES.listMembers.response
  const members = new Map(known.map(member => [member.id, member]))
  const own = EXAMPLES.getProfile.response
  const profiles = new Map<string, Omit<Profile, "member">>(
    known.map(({ id, name }) => {
      const { signIns } = EXAMPLES.getMember.response
      const { member, ...profile } = own
      return [id, id === member.id ? profile : { googleName: name, displayName: null, firstSignedInAt: signIns!.firstAt, lastSignedInAt: signIns!.lastAt }]
    }),
  )
  const groups = new Map<string, Group>(initial.map(group => [group.id, group]))
  let workspace: WorkspaceView = EXAMPLES.getWorkspace.response
  let created = 0

  const sorted = () => [...groups.values()].sort(byName)
  const everybody = () => [...members.values()].sort((a, b) => Number(b.isActive) - Number(a.isActive) || byName(a, b))
  const memberOf = (id: string): Member => found(members.get(id))
  const profileOf = (id: string): Profile => ({ member: memberOf(id), ...profiles.get(id)! })
  const inside = (groupId: string) => everybody().filter(({ groupIds }) => groupIds.includes(groupId))
  const detailOf = (id: string) => ({ ...found(groups.get(id)), memberCount: inside(id).length, members: inside(id) })
  const place = (memberId: string, ids: (groupIds: string[]) => string[]) => {
    const member = memberOf(memberId)
    const wanted = ids(member.groupIds)
    members.set(memberId, { ...member, groupIds: sorted().map(({ id }) => id).filter(id => wanted.includes(id)) })
  }
  const rowOf = (member: Member, { memberId, role }: Principal): MemberRow => {
    const { firstSignedInAt, lastSignedInAt } = profiles.get(member.id)!
    return { ...member, signIns: role === MemberRole.Admin || member.id === memberId ? { firstAt: firstSignedInAt!, lastAt: lastSignedInAt! } : null }
  }
  function requireFreeName(name: string, id: string | null) {
    if (sorted().some(group => group.id !== id && isSame(group.name, name))) throw conflict("Another group has this name")
  }
  function changeWorkspace({ expectedVersion, validateOnly }: { expectedVersion: number; validateOnly: boolean }, content: Partial<WorkspaceView>, viewerId: string): WorkspaceView {
    if (expectedVersion !== workspace.version) throw conflict("Somebody changed the Workspace meanwhile. Read it again")
    const next: WorkspaceView = { ...workspace, ...content, version: workspace.version + 1, origin: "stored", updatedAt: present(), updatedBy: viewerId }
    if (!validateOnly) workspace = next
    return next
  }

  const handlers: Handlers<typeof MEMBER_OPERATIONS & typeof ORGANIZATION_OPERATIONS> = {
    listMembers: async () => ({ members: everybody(), historical, groups: sorted() }),
    async searchMembers({ query, principal }) {
      const { text, role, status, group, sort } = query
      if (sort === "last_sign_in" && principal.role !== MemberRole.Admin) throw new ApiError(Forbidden, "Only an Admin sees when a member signed in")
      const rows = everybody()
        .filter(member => has(text, member.name, member.email, member.title) && (!role || member.role === role) && (!status || member.isActive === (status === "active")) && (!group || member.groupIds.includes(group)))
        .sort(byName)
        .map(member => rowOf(member, principal))
      if (sort === "role") rows.sort((a, b) => a.role.localeCompare(b.role))
      if (sort === "last_sign_in") rows.sort((a, b) => b.signIns!.lastAt.localeCompare(a.signIns!.lastAt))
      return page(rows, query)
    },
    async getMember({ params: { memberId }, principal }) {
      const member = memberOf(memberId)
      return { ...rowOf(member, principal), groups: sorted().filter(({ id }) => member.groupIds.includes(id)) }
    },
    getProfile: async ({ viewerId }) => profileOf(viewerId),
    async updateProfile({ body: { displayName, title }, viewerId }) {
      const [member, profile] = [memberOf(viewerId), profiles.get(viewerId)!]
      const chosen = displayName === undefined ? profile.displayName : displayName
      profiles.set(viewerId, { ...profile, displayName: chosen })
      members.set(viewerId, { ...member, name: chosen ?? profile.googleName!, title: title === undefined ? member.title : title })
      return profileOf(viewerId)
    },
    async updateMember({ params: { memberId }, body }) {
      const changed = { ...memberOf(memberId), ...body }
      const others = everybody().filter(({ id }) => id !== memberId)
      if (![...others, changed].some(({ role, isActive }) => role === MemberRole.Admin && isActive)) throw conflict("This is the last active Admin. Make another member an Admin first")
      members.set(memberId, changed)
      return changed
    },

    getWorkspace: async () => workspace,
    updateWorkspace: async ({ body: { name = workspace.name, description = workspace.description, ...change }, viewerId }) => changeWorkspace(change, { name, description }, viewerId),
    resetWorkspace: async ({ body, viewerId }) => changeWorkspace(body, workspace.defaults, viewerId),

    listGroups: async ({ query }) => page(sorted().filter(({ name, description }) => has(query.text, name, description)).map(group => ({ ...group, memberCount: inside(group.id).length })), query),
    getGroup: async ({ params }) => detailOf(params.groupId),
    async createGroup({ body }) {
      requireFreeName(body.name, null)
      const id = `group-${++created}`
      groups.set(id, { id, ...body })
      return detailOf(id)
    },
    async updateGroup({ params: { groupId }, body }) {
      const group = found(groups.get(groupId))
      if (body.name !== undefined) requireFreeName(body.name, groupId)
      groups.set(groupId, { ...group, ...body })
      return detailOf(groupId)
    },
    async deleteGroup({ params: { groupId } }) {
      found(groups.get(groupId))
      for (const { id } of inside(groupId)) place(id, ids => ids.filter(other => other !== groupId))
      groups.delete(groupId)
      return { deleted: groupId }
    },
    async addGroupMember({ params: { groupId, memberId } }) {
      found(groups.get(groupId))
      place(memberId, ids => [...ids, groupId])
      return detailOf(groupId)
    },
    async removeGroupMember({ params: { groupId, memberId } }) {
      found(groups.get(groupId))
      place(memberId, ids => ids.filter(id => id !== groupId))
      return detailOf(groupId)
    },
  }
  return { handlers, memberOf, workspaceOf: () => ({ id: workspace.id, name: workspace.name }) }
}
