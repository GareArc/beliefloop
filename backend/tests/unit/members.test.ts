import { describe, expect, test } from "bun:test"
import { Directory, MEMBER_OPERATIONS, Profile } from "@beliefloop/contracts/http"
import { createMemberHandlers } from "../../src/application/members"
import { memberPeople, presetPeople } from "../../src/application/people"
import type { Account } from "../../src/modules/members"
import { directory, principalOf } from "../identity"

const account = (id: string, content: Partial<Account> = {}): Account => ({
  id,
  role: "member",
  isActive: true,
  email: `${id}@example.com`,
  googleName: `Google ${id}`,
  avatarUrl: null,
  displayName: null,
  title: null,
  firstSignedInAt: "2026-01-01T00:00:00.000Z",
  lastSignedInAt: "2026-01-02T00:00:00.000Z",
  ...content,
})
const input = (memberId: string, body: object = {}, params: object = {}) => ({ params, query: {}, body, principal: principalOf(memberId, "admin"), viewerId: memberId }) as never

describe("the directory of a deployment", () => {
  const accounts = [account("member-1", { displayName: "Alex Chen" }), account("member-2", { isActive: false })]
  const peopleWith = (participants: string[]) =>
    memberPeople({ members: { find: async id => accounts.find(known => known.id === id) ?? null, list: async () => accounts }, groups: { list: async () => [{ id: "group-1", name: "Support", description: null, memberIds: ["member-2"] }], idsOf: async () => [] }, participants: async () => participants, preset: directory })

  test("holds accounts only, and names who else stands in a record", async () => {
    const found = Directory.parse(await peopleWith(["alex", "member-1", "member-2", "gone"]).directory())
    expect(found.members.map(({ id, name, isActive }) => [id, name, isActive])).toEqual([["member-1", "Alex Chen", true], ["member-2", "Google member-2", false]])
    // The preset name if workspace.yaml has one, and otherwise the ID as it was recorded.
    expect(found.historical).toEqual([{ id: "alex", name: "Alex Chen" }, { id: "gone", name: "gone" }])
    // The groups that an Admin made, and never the preset ones.
    expect(found.groups).toEqual([{ id: "group-1", name: "Support", description: null }])
    expect(found.members.map(({ groupIds }) => groupIds)).toEqual([[], ["group-1"]])
  })

  test("lists no preset member whom no record names, and finds none as an account", async () => {
    const people = peopleWith([])
    expect((await people.directory()).historical).toEqual([])
    for (const { id } of directory.members) expect(await people.find(id)).toBeNull()
  })
})

describe("simulated members", () => {
  const handlers = createMemberHandlers({ people: presetPeople(directory), members: null })

  test("can be read", async () => {
    const { members, groups } = await handlers.listMembers(input("alex"))
    expect(members.map(({ id }) => id)).toEqual(["alex", "robin", "sam", "jo"])
    expect(groups).toHaveLength(2)
    expect(Profile.parse(await handlers.getProfile(input("robin")))).toMatchObject({ member: { id: "robin", email: null }, googleName: null, firstSignedInAt: null })
  })

  test("cannot be changed", async () => {
    await expect(handlers.updateProfile(input("alex", { title: "Chief" }))).rejects.toMatchObject({ code: "unsupported" })
    await expect(handlers.updateMember(input("alex", { role: "admin" }, { memberId: "robin" }))).rejects.toMatchObject({ code: "unsupported" })
  })
})

test("a profile text loses the spaces around it, keeps its limit, and cannot be blank", () => {
  const { body } = MEMBER_OPERATIONS.updateProfile
  expect(body.parse({ displayName: `  ${"a".repeat(80)}  `, title: null })).toEqual({ displayName: "a".repeat(80), title: null })
  expect(body.parse({})).toEqual({})
  for (const refused of [{ displayName: "a".repeat(81) }, { title: "   " }, { title: "" }, { email: "x@example.com" }, { role: "admin" }]) expect(body.safeParse(refused).success).toBe(false)
})
