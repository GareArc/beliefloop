import { z } from "zod"
import { Id, Text } from "../primitives"
import { Access } from "./access"
import { Group, Member } from "./members"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery } from "./operation"
import { changeOf, settingsMeta } from "./settings"

// The one Workspace and its groups. Owner: the members module, and the settings of the area `workspace`.
//
// A group sorts people for people. It decides nothing about what somebody sees, may do or is asked, and no Belief, Ticket,
// source or judgment knows of one.

// Spaces around a text are dropped before the length counts.
const WorkspaceName = Text.trim().max(80)
const Description = Text.trim().max(500).nullable()

export const WorkspaceView = z.strictObject({
  id: Id.describe("There is one Workspace, so no operation asks for this"),
  name: Text.describe("What `GET /api/session` tells too"),
  description: Text.nullable(),
  defaults: z.strictObject({ name: Text, description: Text.nullable() }).describe("What a reset brings back. It comes with the installation"),
  ...settingsMeta,
})
export type WorkspaceView = z.infer<typeof WorkspaceView>

export const GroupSummary = Group.extend({ memberCount: z.int().nonnegative().describe("Also counts disabled accounts") })
export type GroupSummary = z.infer<typeof GroupSummary>
export const GroupDetail = GroupSummary.extend({ members: z.array(Member).describe("Active ones by name, then disabled ones") })
export type GroupDetail = z.infer<typeof GroupDetail>

const GroupName = Text.trim().max(80).describe("No other group has it, in whatever letter case. `conflict` otherwise")
const groupId = { groupId: Id }
const membership = { groupId: Id, memberId: Id }
const empty = z.strictObject({})
const { Conflict, Unsupported } = ApiErrorCode

export const ORGANIZATION_OPERATIONS = {
  getWorkspace: operation({ method: HttpMethod.Get, path: "/api/workspace", summary: "Name and description of the Workspace", response: WorkspaceView }),
  updateWorkspace: operation({
    method: HttpMethod.Patch,
    path: "/api/workspace",
    summary: "Changes the name or the description. What is left out stays. `conflict` if somebody else changed them meanwhile",
    access: Access.Admin,
    errors: [Conflict],
    body: changeOf({ name: WorkspaceName.optional(), description: Description.optional() }),
    response: WorkspaceView,
  }),
  resetWorkspace: operation({
    method: HttpMethod.Post,
    path: "/api/workspace/reset",
    summary: "Brings back the name and the description of the installation. `conflict` if somebody else changed them meanwhile",
    access: Access.Admin,
    errors: [Conflict],
    body: changeOf({}),
    response: WorkspaceView,
  }),

  listGroups: operation({
    method: HttpMethod.Get,
    path: "/api/groups",
    summary: "Groups by name. They sort people and change neither what anybody sees nor what is investigated",
    query: { text: Text.optional().describe("Every word of it occurs in the name or the description, in any case"), ...pageQuery },
    response: pageOf(GroupSummary),
  }),
  getGroup: operation({ method: HttpMethod.Get, path: "/api/groups/:groupId", summary: "One group with its members", params: groupId, response: GroupDetail }),
  createGroup: operation({
    method: HttpMethod.Post,
    path: "/api/groups",
    summary: "Creates an empty group. `unsupported` for simulated members, like every change of a group",
    access: Access.Admin,
    errors: [Conflict, Unsupported],
    body: z.strictObject({ name: GroupName, description: Description.default(null) }),
    response: GroupDetail,
  }),
  updateGroup: operation({
    method: HttpMethod.Patch,
    path: "/api/groups/:groupId",
    summary: "Changes the name or the description. What is left out stays",
    access: Access.Admin,
    errors: [Conflict, Unsupported],
    params: groupId,
    body: z.strictObject({ name: GroupName.optional(), description: Description.optional() }),
    response: GroupDetail,
  }),
  deleteGroup: operation({
    method: HttpMethod.Delete,
    path: "/api/groups/:groupId",
    summary: "Deletes the group and touches no member. `not_found` if it is gone already",
    access: Access.Admin,
    errors: [Unsupported],
    params: groupId,
    body: empty,
    response: z.strictObject({ deleted: Id }),
  }),
  addGroupMember: operation({
    method: HttpMethod.Put,
    path: "/api/groups/:groupId/members/:memberId",
    summary: "Puts a member into the group, beside any other group. Again, it changes nothing",
    access: Access.Admin,
    errors: [Unsupported],
    params: membership,
    body: empty,
    response: GroupDetail,
  }),
  removeGroupMember: operation({
    method: HttpMethod.Delete,
    path: "/api/groups/:groupId/members/:memberId",
    summary: "Takes a member out of the group. Again, it changes nothing",
    access: Access.Admin,
    errors: [Unsupported],
    params: membership,
    body: empty,
    response: GroupDetail,
  }),
}
