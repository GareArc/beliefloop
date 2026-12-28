import { z } from "zod"
import type { Id } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type GroupDetail, type Handlers, type ORGANIZATION_OPERATIONS, SettingsArea, type WorkspaceView } from "@beliefloop/contracts/http"
import { type GroupResult, type Groups, GroupStatus, MembershipStatus } from "../modules/members"
import type { CurrentSettings, Settings, SettingsChangeInput, SettingsService } from "../modules/settings"
import { matcherOf } from "./matching"
import type { People } from "./people"
import { metaOf } from "./settings"

const WorkspaceValues = z.strictObject({ name: z.string(), description: z.string().nullable() })
type WorkspaceValues = z.infer<typeof WorkspaceValues>
export type WorkspaceSettings = Settings<WorkspaceValues>

// The name in workspace.yaml is what the installation starts with. An Admin changes it here and nothing has to be restarted.
export const defineWorkspace = (settings: Pick<SettingsService, "define">, { name }: { name: string }): WorkspaceSettings =>
  settings.define({ area: SettingsArea.Workspace, values: WorkspaceValues, defaults: { name, description: null } })

export type OrganizationPorts = {
  workspaceId: Id
  workspace: WorkspaceSettings
  people: People
  // Null with a simulated identity: the groups of its preset members can be read and not changed.
  groups: Groups | null
}

const changedMeanwhile = () => new ApiError(ApiErrorCode.Conflict, "Somebody changed the Workspace meanwhile. Read it again")
const noGroup = () => new ApiError(ApiErrorCode.NotFound, "There is no such group")

export function createOrganizationHandlers({ workspaceId, workspace, people, groups }: OrganizationPorts): Handlers<typeof ORGANIZATION_OPERATIONS> {
  const viewOf = (current: CurrentSettings<WorkspaceValues>): WorkspaceView => ({ id: workspaceId, ...current.values, defaults: workspace.defaults, ...metaOf(current) })

  async function change(input: SettingsChangeInput<WorkspaceValues>, validateOnly: boolean): Promise<WorkspaceView> {
    if (validateOnly) {
      const [{ next }, { version }] = [await workspace.prepare(input), await workspace.current()]
      if (version !== input.expectedVersion) throw changedMeanwhile()
      return viewOf(next)
    }
    const changed = await workspace.change(input)
    if (!changed) throw changedMeanwhile()
    return viewOf(changed)
  }

  async function detailOf(groupId: Id): Promise<GroupDetail> {
    const { groups: known, members } = await people.directory()
    const group = known.find(({ id }) => id === groupId)
    if (!group) throw noGroup()
    const inside = members.filter(({ groupIds }) => groupIds.includes(groupId))
    return { ...group, memberCount: inside.length, members: inside }
  }

  function writable(): Groups {
    if (!groups) throw new ApiError(ApiErrorCode.Unsupported, "The members of this server are simulated, and their groups cannot be changed")
    return groups
  }
  function written(result: GroupResult): Promise<GroupDetail> {
    if (result.status === GroupStatus.Done) return detailOf(result.id)
    if (result.status === GroupStatus.NotFound) throw noGroup()
    throw new ApiError(ApiErrorCode.Conflict, "Another group has this name")
  }
  function placed(groupId: Id, status: MembershipStatus): Promise<GroupDetail> {
    if (status === MembershipStatus.NoGroup) throw noGroup()
    if (status === MembershipStatus.NoMember) throw new ApiError(ApiErrorCode.NotFound, "There is no such member")
    return detailOf(groupId)
  }

  return {
    getWorkspace: async () => viewOf(await workspace.current()),
    async updateWorkspace({ body: { expectedVersion, validateOnly, ...given }, viewerId: memberId }) {
      const { values, version } = await workspace.current()
      // One that came too late goes on to `change`, which records the conflict.
      if (version < expectedVersion) throw changedMeanwhile()
      const { name = values.name, description = values.description } = given
      return change({ actor: { kind: "member", memberId }, expectedVersion, values: { name, description } }, validateOnly)
    },
    resetWorkspace: ({ body: { expectedVersion, validateOnly }, viewerId: memberId }) =>
      change({ actor: { kind: "member", memberId }, expectedVersion, values: workspace.defaults, action: "reset" }, validateOnly),

    async listGroups({ query: { text, limit, offset } }) {
      const { groups: known, members } = await people.directory()
      const matches = matcherOf(text)
      const found = known.filter(({ name, description }) => matches(name, description))
      const items = found.slice(offset, offset + limit).map(group => ({ ...group, memberCount: members.filter(({ groupIds }) => groupIds.includes(group.id)).length }))
      return { items, total: found.length, limit, offset }
    },
    getGroup: ({ params: { groupId } }) => detailOf(groupId),
    createGroup: async ({ body }) => written(await writable().create(body)),
    updateGroup: async ({ params: { groupId }, body }) => written(await writable().update(groupId, body)),
    async deleteGroup({ params: { groupId } }) {
      if (!(await writable().remove(groupId))) throw noGroup()
      return { deleted: groupId }
    },
    addGroupMember: async ({ params: { groupId, memberId } }) => placed(groupId, await writable().addMember(groupId, memberId)),
    removeGroupMember: async ({ params: { groupId, memberId } }) => placed(groupId, await writable().removeMember(groupId, memberId)),
  }
}
