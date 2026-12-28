import { AUTH_EXCHANGES, type MemberRole, type Principal } from "@beliefloop/contracts/http"
import { MEMBERS } from "@beliefloop/contracts/http/examples"
import { simulatedIdentity } from "../src/application/identity"
import { type People, presetPeople } from "../src/application/people"
import type { ApiOptions } from "../src/http/api"
import { toDirectory } from "../src/shared/workspace"

// The preset members of workspace.yaml. `alex` is an Admin.
export const directory = toDirectory(Bun.YAML.parse(await Bun.file(new URL("../workspace.yaml", import.meta.url)).text()))
export const people = presetPeople(directory)
const examplePeople: People = { find: async id => MEMBERS.find(({ id: known }) => known === id) ?? null, directory: async () => ({ members: MEMBERS, historical: [], groups: [] }) }

// SIMULATED. What `createApi` needs to serve without a sign-in. The header X-Member-Id selects a member.
export function simulatedApi(of: People = people): Pick<ApiOptions<typeof AUTH_EXCHANGES>, "authenticate" | "exchanges" | "publicOrigin"> {
  const { authenticate, exchanges, publicOrigin } = simulatedIdentity(of)
  return { authenticate, exchanges: { operations: AUTH_EXCHANGES, handlers: exchanges }, publicOrigin }
}
// The same with the members of the examples.
export const exampleApi = () => simulatedApi(examplePeople)

export const principalOf = (memberId: string, role: MemberRole = "member"): Principal => ({ memberId, role, expiresAt: null })

// For `compose`.
export const SIMULATED_IDENTITY = { kind: "simulated" } as const
