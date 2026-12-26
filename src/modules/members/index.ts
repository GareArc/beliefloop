import type { Id } from "../../../contracts"
import type { Account, MemberRole, VerifiedIdentity } from "./ports"

export * from "./ports"

export type ProfileChange = { displayName?: string | null; title?: string | null }
export type AccountChange = { role?: MemberRole; isActive?: boolean }
export const ChangeStatus = { Changed: "changed", NotFound: "not_found", LastAdmin: "last_admin", NotAllowed: "not_allowed" } as const
export type ChangeResult = { status: "changed"; account: Account } | { status: "not_found" | "last_admin" | "not_allowed" }

// The persistent accounts. Real identities only: a preset member never appears here.
export type Members = {
  // Registers the identity on its first sign-in and refreshes what the provider says on every later one. Any number of
  // concurrent first sign-ins of one identity create one account. A disabled account is returned as it is and not
  // refreshed: the caller refuses the sign-in.
  // The account with the bootstrap address becomes Admin if there is no active Admin at that moment.
  signIn(identity: VerifiedIdentity): Promise<Account>
  // Reads the present state, so that a role or a disabled account takes effect with the next request.
  find(id: Id): Promise<Account | null>
  // Active ones by name, then disabled ones.
  list(): Promise<Account[]>
  updateProfile(id: Id, change: ProfileChange): Promise<Account | null>
  // `actorId` has to be an active Admin. Disabling also ends every session of the account in the same transaction. The
  // last active Admin can neither be disabled nor lose the role, also when two requests race.
  update(actorId: Id, id: Id, change: AccountChange): Promise<ChangeResult>
}
