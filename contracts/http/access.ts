import { z } from "zod"
import { Id, Timestamp, type ValueOf } from "../primitives"

// Who may do what. Two roles and no permission engine: a role names its permissions here and nowhere else.
export const MemberRole = { Admin: "admin", Member: "member" } as const
export type MemberRole = ValueOf<typeof MemberRole>

// What a screen offers. The server decides by the `access` of each operation, whatever a screen shows.
export const Permission = {
  // Read shared knowledge and evidence, discuss and resolve Tickets, keep a personal read state and pins.
  Participate: "participate",
  // Finish the one-time setup of the workspace, and change its name and description.
  ManageWorkspace: "manage_workspace",
  // Repositories and documents.
  ManageSources: "manage_sources",
  // Roles, disabled accounts and groups.
  ManageMembers: "manage_members",
} as const
export type Permission = ValueOf<typeof Permission>

export const PERMISSIONS: Readonly<Record<MemberRole, readonly Permission[]>> = {
  admin: Object.values(Permission),
  member: [Permission.Participate],
}

// The least that an operation asks for.
export const Access = { Member: "member", Admin: "admin" } as const
export type Access = ValueOf<typeof Access>

// The signed-in member behind one request, as the server knows them at that moment. `expiresAt` is when the session ends,
// or null for a simulated identity. `sessionId` is the public name of that session, which opens nothing, and a simulated
// identity has none. No answer holds a principal.
export const Principal = z.strictObject({ memberId: Id, role: z.enum(MemberRole), expiresAt: Timestamp.nullable(), sessionId: Id.optional() })
export type Principal = z.infer<typeof Principal>

export const isAllowed = ({ role }: Pick<Principal, "role">, access: Access): boolean => access === Access.Member || role === MemberRole.Admin

// Selects a preset member in a fixture, a replay or a demonstration, which run without a sign-in. A real deployment never
// reads it, so it is no part of the API.
export const SIMULATED_MEMBER_HEADER = "X-Member-Id"
