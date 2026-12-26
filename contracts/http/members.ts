import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access, MemberRole } from "./access"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery } from "./operation"

// Members, the own profile and the administration of accounts. Owner: the members module.

export const Member = z.strictObject({
  // Stable. It attributes comments, resolutions, read state and pins, and it never changes with a name or an address.
  id: Id,
  name: Text,
  title: Text.nullable(),
  // Both come from Google. Null for a simulated member.
  email: z.email().nullable(),
  avatarUrl: z.url().nullable(),
  role: z.enum(MemberRole),
  // False once an Admin disabled the account. It keeps its attributions.
  isActive: z.boolean(),
  // By the name of the group.
  groupIds: z.array(Id),
})
export type Member = z.infer<typeof Member>
// Groups organize people. They change neither what anybody sees nor what is investigated.
export const Group = z.strictObject({ id: Id, name: Text, description: Text.nullable() })
export type Group = z.infer<typeof Group>

export const Directory = z.strictObject({
  // Active accounts by name, then disabled ones. Mention only active ones.
  members: z.array(Member),
  // Identities without an account that earlier records name, such as a preset member before the sign-in existed. They can
  // be shown and filtered by, and never mentioned or signed in.
  historical: z.array(z.strictObject({ id: Id, name: Text })),
  // By name.
  groups: z.array(Group),
})
export type Directory = z.infer<typeof Directory>

export const Profile = z.strictObject({
  member: Member,
  // What Google calls the person. It is the name while `displayName` is null.
  googleName: Text.nullable(),
  // What the person chose. Signing in again changes neither this nor `member.title`.
  displayName: Text.nullable(),
  firstSignedInAt: Timestamp.nullable(),
  lastSignedInAt: Timestamp.nullable(),
})
export type Profile = z.infer<typeof Profile>

const SignIns = z
  .strictObject({ firstAt: Timestamp, lastAt: Timestamp })
  .nullable()
  .describe("Only for an Admin and for the member. Null for anybody else, and for a simulated member, who never signs in")
export const MemberRow = Member.extend({ signIns: SignIns })
export type MemberRow = z.infer<typeof MemberRow>
export const MemberDetail = MemberRow.extend({ groups: z.array(Group) })
export type MemberDetail = z.infer<typeof MemberDetail>

export const MemberStatus = { Active: "active", Disabled: "disabled" } as const
export type MemberStatus = ValueOf<typeof MemberStatus>
export const MemberSort = { Name: "name", Role: "role", LastSignIn: "last_sign_in" } as const
export type MemberSort = ValueOf<typeof MemberSort>

// Spaces around it are dropped before the length counts.
const ProfileText = Text.trim().max(80)

export const MEMBER_OPERATIONS = {
  listMembers: operation({ method: HttpMethod.Get, path: "/api/members", summary: "Everybody who has signed in, and who else stands in earlier records", response: Directory }),
  searchMembers: operation({
    method: HttpMethod.Get,
    path: "/api/members/search",
    summary: "One page of the members that every filter lets through. `listMembers` has all of them at once, for a mention",
    // Only for the order by the last sign-in.
    errors: [ApiErrorCode.Forbidden],
    query: {
      text: Text.optional().describe("Every word of it occurs in the name, the address or the job title, in any case"),
      role: z.enum(MemberRole).optional(),
      status: z.enum(MemberStatus).optional(),
      group: Id.optional().describe("Lets nobody through if there is no such group"),
      sort: z.enum(MemberSort).default(MemberSort.Name).describe("`role`: Admins first. `last_sign_in`: the latest first, only for an Admin and otherwise `forbidden`. Then by name"),
      ...pageQuery,
    },
    response: pageOf(MemberRow),
  }),
  getMember: operation({ method: HttpMethod.Get, path: "/api/members/:memberId", summary: "One member with the groups. `not_found` for somebody who only stands in earlier records", params: { memberId: Id }, response: MemberDetail }),
  getProfile: operation({ method: HttpMethod.Get, path: "/api/me", summary: "The own profile", response: Profile }),
  updateProfile: operation({
    method: HttpMethod.Patch,
    path: "/api/me",
    summary: "Changes the own display name and job title. Null removes one, and what is left out stays. Address, avatar and role are not editable here. `unsupported` for a simulated member",
    errors: [ApiErrorCode.Unsupported],
    body: z.strictObject({ displayName: ProfileText.nullable().optional(), title: ProfileText.nullable().optional() }),
    response: Profile,
  }),
  updateMember: operation({
    method: HttpMethod.Patch,
    path: "/api/members/:memberId",
    summary: "Changes a role, or disables an account and ends its sessions. `conflict` if no active Admin would be left, and `unsupported` for simulated members",
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict, ApiErrorCode.Unsupported],
    params: { memberId: Id },
    body: z.strictObject({ role: z.enum(MemberRole).optional(), isActive: z.boolean().optional() }),
    response: Member,
  }),
}
