import { describe, expect, test } from "bun:test"
import { type Member, MemberRole } from "../../contracts/http"
import { filterAndSortMembers, memberSummaryCounts } from "../../web/src/features/members/members-utils"

function makeMember(overrides: Partial<Member> & { id: string; name: string }): Member {
  return {
    id: overrides.id,
    name: overrides.name,
    email: overrides.email ?? `${overrides.id}@acme.test`,
    title: overrides.title ?? null,
    avatarUrl: overrides.avatarUrl ?? null,
    role: overrides.role ?? MemberRole.Member,
    isActive: overrides.isActive ?? true,
    groupIds: overrides.groupIds ?? [],
  }
}

describe("members-utils", () => {
  const members: Member[] = [
    makeMember({ id: "robin", name: "Robin Park", title: "Platform Engineer", role: MemberRole.Member, isActive: true }),
    makeMember({ id: "alex", name: "Alex Chen", title: "Staff Engineer", role: MemberRole.Admin, isActive: true }),
    makeMember({ id: "sam", name: "Sam Rivera", email: "sam.old@acme.test", title: "QA Lead", role: MemberRole.Member, isActive: false }),
  ]

  test("counts total, admins, active, and disabled members", () => {
    expect(memberSummaryCounts(members)).toEqual({ total: 3, admins: 1, active: 2, disabled: 1 })
  })

  test("filters by multi-word query across name, email, and title", () => {
    expect(filterAndSortMembers(members, { query: "platform robin", filter: "all", sort: "name" }).map(m => m.id)).toEqual(["robin"])
    expect(filterAndSortMembers(members, { query: "sam.old", filter: "all", sort: "name" }).map(m => m.id)).toEqual(["sam"])
    expect(filterAndSortMembers(members, { query: "", filter: "admins", sort: "name" }).map(m => m.id)).toEqual(["alex"])
    expect(filterAndSortMembers(members, { query: "", filter: "disabled", sort: "name" }).map(m => m.id)).toEqual(["sam"])
    expect(filterAndSortMembers(members, { query: "", filter: "active", sort: "name" }).map(m => m.id)).toEqual(["alex", "robin"])
  })

  test("sorts by admins first, name, and active first", () => {
    expect(filterAndSortMembers(members, { query: "", filter: "all", sort: "role" }).map(m => m.id)).toEqual(["alex", "robin", "sam"])
    expect(filterAndSortMembers(members, { query: "", filter: "all", sort: "name" }).map(m => m.id)).toEqual(["alex", "robin", "sam"])
    expect(filterAndSortMembers(members, { query: "", filter: "all", sort: "status" }).map(m => m.id)).toEqual(["alex", "robin", "sam"])
  })
})
