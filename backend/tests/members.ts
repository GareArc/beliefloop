import type { Directory, Member } from "@beliefloop/contracts/http"
import type { People } from "../src/application/people"
import { type Account, ChangeStatus, type Members, nameOf } from "../src/modules/members"
import type { Clock } from "../src/shared/clock"

// SIMULATED. Accounts in memory, with the rules that the sign-in relies on. Unlike the stored ones, disabling an account
// here leaves its sessions, so that a test sees who refuses them. `onChange` runs after every change.
export function memoryMembers(clock: Clock, { bootstrapAdminEmail = null as string | null, onChange = async (_: Account, _identity: { issuer: string; subject: string }) => {} } = {}) {
  const accounts = new Map<string, Account>()
  const identities = new Map<string, { issuer: string; subject: string }>()

  async function save(account: Account): Promise<Account> {
    accounts.set(account.id, account)
    await onChange(account, identities.get(account.id)!)
    return account
  }

  const members: Members = {
    isEligible: async ({ isActive }) => isActive,
    adminProblem: async () => null,
    async signIn({ issuer, subject, email, name, avatarUrl }) {
      const now = clock.now().toISOString()
      const known = [...identities].find(([, identity]) => identity.issuer === issuer && identity.subject === subject)
      const account = known && accounts.get(known[0])!
      if (account && !account.isActive) return account
      const fresh = { email, googleName: name, avatarUrl, lastSignedInAt: now }
      if (account) return save({ ...account, ...fresh })
      const id = `member-${accounts.size + 1}`
      identities.set(id, { issuer, subject })
      return save({ id, role: email === bootstrapAdminEmail ? "admin" : "member", isActive: true, displayName: null, title: null, firstSignedInAt: now, ...fresh })
    },
    find: async id => accounts.get(id) ?? null,
    list: async () => [...accounts.values()],
    async updateProfile(id, change) {
      const account = accounts.get(id)
      return account ? save({ ...account, ...change }) : null
    },
    async update(_, id, change) {
      const account = accounts.get(id)
      return account ? { status: ChangeStatus.Changed, account: await save({ ...account, ...change }) } : { status: ChangeStatus.NotFound }
    },
  }

  const toMember = (account: Account): Member => {
    const { id, title, email, avatarUrl, role, isActive } = account
    return { id, name: nameOf(account), title, email, avatarUrl, role, isActive, groupIds: [] }
  }
  const people: People = {
    async find(id) {
      const account = accounts.get(id)
      return account ? toMember(account) : null
    },
    directory: async (): Promise<Directory> => ({ members: [...accounts.values()].map(toMember), historical: [], groups: [] }),
  }
  return { members, people }
}
