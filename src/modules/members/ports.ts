import type { Id, Timestamp } from "../../../contracts"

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
