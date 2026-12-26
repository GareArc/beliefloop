import type { Id } from "../../../contracts"
import type { Clock } from "../../shared/clock"
import { type Account, type AccountChange, type AccountsInTurn, domainOf, type MemberPolicy, type MemberStore, nameOf, type ProfileChange, type VerifiedIdentity } from "./ports"

export * from "./groups"
export * from "./ports"

export const ChangeStatus = { Changed: "changed", NotFound: "not_found", LastAdmin: "last_admin", NotAllowed: "not_allowed" } as const
// Why nobody is an Admin and nobody can become one by signing in, before an operator acts.
export const AdminProblem = { NoBootstrapAddress: "no_bootstrap_address", BootstrapDisabled: "bootstrap_disabled" } as const
export type AdminProblem = (typeof AdminProblem)[keyof typeof AdminProblem]
export type ChangeResult = { status: "changed"; account: Account } | { status: "not_found" | "last_admin" | "not_allowed" }

// The persistent accounts. Real identities only: a preset member never appears here.
//
// An account is eligible while it is active and its address is of the allowed domain. After another domain was configured,
// the earlier accounts stay with their role and everything that they wrote. They cannot enter, and their Admins do not count.
export type Members = {
  // Registers the identity on its first sign-in and refreshes what the provider says on every later one. Any number of
  // concurrent first sign-ins of one identity create one account. A disabled account is returned as it is and not
  // refreshed: the caller refuses the sign-in.
  // The account with the bootstrap address becomes Admin if there is no eligible Admin at that moment.
  signIn(identity: VerifiedIdentity): Promise<Account>
  // Reads the present state, so that a role or a disabled account takes effect with the next request.
  find(id: Id): Promise<Account | null>
  isEligible(account: Pick<Account, "isActive" | "email">): Promise<boolean>
  // Null if there is an eligible Admin, or if the bootstrap address can still become one.
  adminProblem(): Promise<AdminProblem | null>
  // Active ones by name, then disabled ones.
  list(): Promise<Account[]>
  // Null if there is no active account with this ID.
  updateProfile(id: Id, change: ProfileChange): Promise<Account | null>
  // `actorId` has to be an eligible Admin. Disabling also ends every session of the account in the same transaction. The
  // last eligible Admin can neither be disabled nor lose the role, also when two requests race.
  update(actorId: Id, id: Id, change: AccountChange): Promise<ChangeResult>
}

// The policy comes from the store, because a decision inside of a turn needs the one that is committed at that moment.
export type MemberPorts = { store: MemberStore; clock: Clock }

// An address that differs only in case is the same mailbox at Google.
const isSameAddress = (one: string, other: string) => one.toLowerCase() === other.toLowerCase()
const isEligibleBy = ({ isActive, email }: Pick<Account, "isActive" | "email">, { allowedDomain }: MemberPolicy) => isActive && domainOf(email) === allowedDomain
const isAdminBy = (account: Account | null, policy: MemberPolicy) => account !== null && account.role === "admin" && isEligibleBy(account, policy)

// Creates the account of an identity, or brings a known one up to date. A disabled one is returned as it is.
export async function register(accounts: AccountsInTurn, { issuer, subject, email, name, avatarUrl }: VerifiedIdentity, now: string): Promise<Account> {
  const known = await accounts.findByIdentity({ issuer, subject })
  if (known && !known.isActive) return known
  // An account always has a name to show, also if Google gives none.
  const provided = { email, googleName: name.trim() || email, avatarUrl: avatarUrl !== null && URL.canParse(avatarUrl) ? avatarUrl : null, lastSignedInAt: now }
  const newcomer = { role: "member", isActive: true, displayName: null, title: null, firstSignedInAt: now } as const
  const account: Account = { id: `member-${crypto.randomUUID()}`, ...newcomer, ...known, ...provided }
  if (known) await accounts.refresh(known.id, provided)
  else await accounts.add(account, { issuer, subject })
  return account
}

async function makeAdmin(accounts: AccountsInTurn, account: Account, now: string): Promise<Account> {
  const admin: Account = { ...account, role: "admin" }
  await accounts.setStanding(admin, now)
  return admin
}

// Makes an active Admin of the identity that an operator named at the command line, also if its account was disabled.
export async function registerAdmin(accounts: AccountsInTurn, identity: VerifiedIdentity, now: string): Promise<Account> {
  const known = await accounts.findByIdentity(identity)
  if (known && !known.isActive) {
    await accounts.setStanding({ ...known, isActive: true }, now)
    await accounts.endSessions(known.id)
  }
  return makeAdmin(accounts, await register(accounts, identity, now), now)
}

export function createMembers({ store, clock }: MemberPorts): Members {
  return {
    isEligible: async account => isEligibleBy(account, await store.policy()),

    async adminProblem() {
      const [accounts, policy] = [await store.list(), await store.policy()]
      const { bootstrapAdminEmail } = policy
      if (accounts.some(account => isAdminBy(account, policy))) return null
      if (bootstrapAdminEmail === null) return AdminProblem.NoBootstrapAddress
      // Signing in does not bring a disabled account back.
      const intended = accounts.filter(({ email }) => isSameAddress(email, bootstrapAdminEmail))
      return intended.length > 0 && intended.every(({ isActive }) => !isActive) ? AdminProblem.BootstrapDisabled : null
    },

    signIn: identity =>
      store.inTurn(async accounts => {
        const now = clock.now().toISOString()
        const account = await register(accounts, identity, now)
        const policy = await accounts.policy()
        // Decided by the address alone and never by who came first.
        const isIntended = account.isActive && policy.bootstrapAdminEmail !== null && isSameAddress(identity.email, policy.bootstrapAdminEmail)
        if (!isIntended || (await accounts.admins()).some(admin => isAdminBy(admin, policy))) return account
        return makeAdmin(accounts, account, now)
      }),

    find: id => store.find(id),

    async list() {
      const accounts = await store.list()
      return accounts.toSorted((a, b) => Number(b.isActive) - Number(a.isActive) || nameOf(a).localeCompare(nameOf(b)) || (a.id < b.id ? -1 : 1))
    },

    updateProfile: (id, change) => store.updateProfile(id, change),

    update: (actorId, id, { role, isActive }) =>
      store.inTurn(async (accounts): Promise<ChangeResult> => {
        const policy = await accounts.policy()
        const isAdmin = (account: Account | null) => isAdminBy(account, policy)
        // The request may have waited here while somebody else took the role away.
        if (!isAdmin(await accounts.find(actorId))) return { status: ChangeStatus.NotAllowed }
        const account = await accounts.find(id)
        if (!account) return { status: ChangeStatus.NotFound }
        const changed: Account = { ...account, role: role ?? account.role, isActive: isActive ?? account.isActive }
        if (isAdmin(account) && !isAdmin(changed) && (await accounts.admins()).filter(isAdmin).length === 1) return { status: ChangeStatus.LastAdmin }
        if (changed.role !== account.role || changed.isActive !== account.isActive) await accounts.setStanding(changed, clock.now().toISOString())
        // Again when the account comes back, because a sign-in that was under way when it was disabled can have left one.
        if (!account.isActive || !changed.isActive) await accounts.endSessions(id)
        return { status: ChangeStatus.Changed, account: changed }
      }),
  }
}
