import type { Examples } from "./examples"
import { GROUPS, MEMBERS } from "./member-examples"
import type { ORGANIZATION_OPERATIONS } from "./organization"

const [alex, robin] = MEMBERS as [(typeof MEMBERS)[number], (typeof MEMBERS)[number]]
const [engineering, product] = GROUPS as [(typeof GROUPS)[number], (typeof GROUPS)[number]]
const defaults = { name: "BeliefLoop", description: null }
const untouched = { id: "default", ...defaults, defaults, version: 0, origin: "default" as const, updatedAt: null, updatedBy: null }
const changed = { ...untouched, description: "What the gateway team knows and has agreed on.", version: 1, origin: "stored" as const, updatedAt: "2026-12-20T09:22:00.000Z", updatedBy: "alex" }
const support = { id: "group-support", name: "Support", description: null }

export const ORGANIZATION_EXAMPLES: Pick<Examples, keyof typeof ORGANIZATION_OPERATIONS> = {
  getWorkspace: { response: untouched },
  updateWorkspace: { body: { expectedVersion: 0, description: changed.description }, response: changed },
  resetWorkspace: { body: { expectedVersion: 1 }, response: { ...untouched, version: 2, origin: "stored", updatedAt: "2026-12-20T09:24:00.000Z", updatedBy: "alex" } },
  listGroups: { query: {}, response: { items: [{ ...engineering, memberCount: 1 }, { ...product, memberCount: 1 }], total: 2, limit: 50, offset: 0 } },
  getGroup: { params: { groupId: engineering.id }, response: { ...engineering, memberCount: 1, members: [robin] } },
  createGroup: { body: { name: "Support" }, response: { ...support, memberCount: 0, members: [] } },
  updateGroup: { params: { groupId: engineering.id }, body: { name: "Platform" }, response: { ...engineering, name: "Platform", memberCount: 1, members: [robin] } },
  deleteGroup: { params: { groupId: engineering.id }, body: {}, response: { deleted: engineering.id } },
  addGroupMember: {
    params: { groupId: engineering.id, memberId: "alex" },
    body: {},
    response: { ...engineering, memberCount: 2, members: [{ ...alex, groupIds: [engineering.id, product.id] }, robin] },
  },
  removeGroupMember: { params: { groupId: engineering.id, memberId: "robin" }, body: {}, response: { ...engineering, memberCount: 0, members: [] } },
}
