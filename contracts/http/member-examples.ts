import type { Examples } from "./examples"
import type { Group, MEMBER_OPERATIONS, Member } from "./members"

// Two invented members. The first one is an Admin.
export const MEMBERS: Member[] = [
  { id: "alex", name: "Alex Chen", title: "Product lead", email: "alex@example.com", avatarUrl: "https://example.com/alex.png", role: "admin", isActive: true, groupIds: ["product"] },
  { id: "robin", name: "Robin Park", title: "Backend engineer", email: "robin@example.com", avatarUrl: null, role: "member", isActive: true, groupIds: ["engineering"] },
]
export const GROUPS: Group[] = [
  { id: "engineering", name: "Engineering", description: "Who builds and runs the gateway" },
  { id: "product", name: "Product", description: null },
]
const [alex, robin] = MEMBERS as [Member, Member]
const [engineering] = GROUPS as [Group]
const ROBIN_SIGN_INS = { firstAt: "2026-12-18T10:00:00.000Z", lastAt: "2026-12-20T07:45:00.000Z" }
const profile = { member: alex, googleName: "Alexandra Chen", displayName: "Alex Chen", firstSignedInAt: "2026-12-18T08:00:00.000Z", lastSignedInAt: "2026-12-20T08:30:00.000Z" }

export const MEMBER_EXAMPLES: Pick<Examples, keyof typeof MEMBER_OPERATIONS> = {
  listMembers: {
    response: { members: MEMBERS, historical: [{ id: "sam", name: "Sam Rivera" }], groups: GROUPS },
  },
  searchMembers: { query: { text: "engineer", status: "active" }, response: { items: [{ ...robin, signIns: ROBIN_SIGN_INS }], total: 1, limit: 50, offset: 0 } },
  getMember: { params: { memberId: "robin" }, response: { ...robin, signIns: ROBIN_SIGN_INS, groups: [engineering] } },
  getProfile: { response: profile },
  updateProfile: { body: { displayName: "Alex Chen", title: "Product lead" }, response: profile },
  updateMember: { params: { memberId: "robin" }, body: { role: "admin" }, response: { ...robin, role: "admin" } },
}
