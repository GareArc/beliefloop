import type { Id, Timestamp } from "@beliefloop/contracts"
import type { AuditRecord } from "../audit"

// What the identity provider proved about a person. `issuer` and `subject` identify the person and never change. An email
// address can be renamed or given to somebody else, so it never finds an account.
export type VerifiedIdentity = { issuer: string; subject: string; email: string; name: string; avatarUrl: string | null }

export type MemberRole = "admin" | "member"

export type Account = {
  id: Id
  role: MemberRole
  isActive: boolean
  // From the identity provider, brought up to date by every sign-in.
  email: string
  googleName: string
  avatarUrl: string | null
  // What the member chose. A sign-in never changes these.
  displayName: string | null
  title: string | null
  firstSignedInAt: Timestamp
  lastSignedInAt: Timestamp
}

export const nameOf = ({ displayName, googleName }: Pick<Account, "displayName" | "googleName">): string => displayName ?? googleName

// The part behind the last @, in lower case.
export const domainOf = (email: string): string => email.slice(email.lastIndexOf("@") + 1).toLowerCase()

export type AccountChange = { role?: MemberRole; isActive?: boolean }
export type ProfileChange = { displayName?: string | null; title?: string | null }
// What a sign-in writes. It has no field for what the member chose, for the role or for the activation.
export type ProvidedProfile = Pick<Account, "email" | "googleName" | "avatarUrl" | "lastSignedInAt">

// Who may enter and who becomes the first Admin, as the sign-in settings say at that moment.
export type MemberPolicy = {
  // In lower case. Null before the first setup: then nobody is eligible.
  allowedDomain: string | null
  // The one address that can become Admin by signing in. Without it nobody can.
  bootstrapAdminEmail: string | null
}

// The accounts while no other sign-in, role change or deactivation can happen, also in another process.
export type AccountsInTurn = {
  policy(): Promise<MemberPolicy>
  find(id: Id): Promise<Account | null>
  findByIdentity(identity: Pick<VerifiedIdentity, "issuer" | "subject">): Promise<Account | null>
  // The active Admins, of whatever domain.
  admins(): Promise<Account[]>
  add(account: Account, identity: Pick<VerifiedIdentity, "issuer" | "subject">): Promise<void>
  refresh(id: Id, profile: ProvidedProfile): Promise<void>
  // Stores the role and the activation of this account. `at` is when it was disabled, if it is.
  setStanding(account: Pick<Account, "id" | "role" | "isActive">, at: Timestamp): Promise<void>
  endSessions(id: Id): Promise<void>
  // Stands or falls with everything else that `work` does.
  record(event: AuditRecord): Promise<void>
}

export interface MemberStore {
  // Runs `work` in one transaction. Everything that decides about a role or an activation goes through here, one after
  // another, so that no two of them rest on the same last Admin.
  inTurn<T>(work: (accounts: AccountsInTurn) => Promise<T>): Promise<T>
  policy(): Promise<MemberPolicy>
  find(id: Id): Promise<Account | null>
  list(): Promise<Account[]>
  // Null if there is no active account with this ID.
  updateProfile(id: Id, change: ProfileChange): Promise<Account | null>
}

export type Group = { id: Id; name: string; description: string | null }
export type GroupWithMembers = Group & { memberIds: Id[] }
export const MembershipStatus = { Done: "done", NoGroup: "no_group", NoMember: "no_member" } as const
export type MembershipStatus = (typeof MembershipStatus)[keyof typeof MembershipStatus]

export interface GroupStore {
  // The groups and their members as they were at one moment.
  list(): Promise<GroupWithMembers[]>
  ofMember(memberId: Id): Promise<Pick<Group, "id" | "name">[]>
  // `key` is the name as it is compared. False if another group has it.
  add(group: Group & { key: string }, at: Timestamp): Promise<boolean>
  update(id: Id, change: Partial<Group & { key: string }>, at: Timestamp): Promise<"done" | "not_found" | "name_taken">
  // With its memberships. False if there is no such group.
  remove(id: Id): Promise<boolean>
  // Puts the member into the group since `addedAt`, or takes them out for null. An earlier membership stays as it is.
  setMember(id: Id, memberId: Id, addedAt: Timestamp | null): Promise<MembershipStatus>
}
