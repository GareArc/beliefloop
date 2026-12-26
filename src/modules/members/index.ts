import type { Id } from "../../../contracts"
import type { Clock } from "../../shared/clock"
import { type Account, type AccountChange, type MemberStore, nameOf, type ProfileChange, type VerifiedIdentity } from "./ports"

export * from "./ports"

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
  // Null if there is no active account with this ID.
  updateProfile(id: Id, change: ProfileChange): Promise<Account | null>
  // `actorId` has to be an active Admin. Disabling also ends every session of the account in the same transaction. The
  // last active Admin can neither be disabled nor lose the role, also when two requests race.
  update(actorId: Id, id: Id, change: AccountChange): Promise<ChangeResult>
}

export type MemberPorts = {
  store: MemberStore
  clock: Clock
  // The one address that can become Admin by signing in. Without it nobody can.
  bootstrapAdminEmail: string | null
}

const isAdmin = (account: Pick<Account, "role" | "isActive"> | null) => account !== null && account.isActive && account.role === "admin"
// An address that differs only in case is the same mailbox at Google.
const isSameAddress = (one: string, other: string) => one.toLowerCase() === other.toLowerCase()

export function createMembers({ store, clock, bootstrapAdminEmail }: MemberPorts): Members {
  return {
    signIn: ({ issuer, subject, email, name, avatarUrl }) =>
      store.inTurn(async accounts => {
        const now = clock.now().toISOString()
        const known = await accounts.findByIdentity({ issuer, subject })
        if (known && !known.isActive) return known
        // An account always has a name to show, also if Google gives none.
        const provided = { email, googleName: name.trim() || email, avatarUrl: avatarUrl !== null && URL.canParse(avatarUrl) ? avatarUrl : null, lastSignedInAt: now }
        const newcomer = { role: "member", isActive: true, displayName: null, title: null, firstSignedInAt: now } as const
        const account: Account = { id: `member-${crypto.randomUUID()}`, ...newcomer, ...known, ...provided }
        if (known) await accounts.refresh(known.id, provided)
        else await accounts.add(account, { issuer, subject })

        // Decided by the address alone and never by who came first.
        const isIntended = bootstrapAdminEmail !== null && isSameAddress(email, bootstrapAdminEmail)
        if (!isIntended || (await accounts.admins()).length > 0) return account
        const admin: Account = { ...account, role: "admin" }
        await accounts.setStanding(admin, now)
        return admin
      }),

    find: id => store.find(id),

    async list() {
      const accounts = await store.list()
      return accounts.toSorted((a, b) => Number(b.isActive) - Number(a.isActive) || nameOf(a).localeCompare(nameOf(b)) || (a.id < b.id ? -1 : 1))
    },

    updateProfile: (id, change) => store.updateProfile(id, change),

    update: (actorId, id, { role, isActive }) =>
      store.inTurn(async (accounts): Promise<ChangeResult> => {
        // The request may have waited here while somebody else took the role away.
        if (!isAdmin(await accounts.find(actorId))) return { status: ChangeStatus.NotAllowed }
        const account = await accounts.find(id)
        if (!account) return { status: ChangeStatus.NotFound }
        const changed: Account = { ...account, role: role ?? account.role, isActive: isActive ?? account.isActive }
        if (isAdmin(account) && !isAdmin(changed) && (await accounts.admins()).length === 1) return { status: ChangeStatus.LastAdmin }
        if (changed.role !== account.role || changed.isActive !== account.isActive) await accounts.setStanding(changed, clock.now().toISOString())
        // Again when the account comes back, because a sign-in that was under way when it was disabled can have left one.
        if (!account.isActive || !changed.isActive) await accounts.endSessions(id)
        return { status: ChangeStatus.Changed, account: changed }
      }),
  }
}
