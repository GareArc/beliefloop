import type { AdminProblem, MemberPolicy } from "../modules/members"
import type { SignInSettings } from "../modules/sign-in"
import type { AuthSettings } from "../shared/config"
import type { Log } from "../shared/log"

export const KEY_REQUIRED = "SETTINGS_ENCRYPTION_KEY is required to store a client secret. Set it, for example with `openssl rand -hex 32`, and start again"
const ADMIN_PROBLEMS: Readonly<Record<AdminProblem, string>> = {
  no_bootstrap_address: "BOOTSTRAP_ADMIN_EMAIL is required while no active account of GOOGLE_ALLOWED_DOMAIN is an Admin",
  bootstrap_disabled: "BOOTSTRAP_ADMIN_EMAIL names a disabled account, and no active account of GOOGLE_ALLOWED_DOMAIN is an Admin. Name another address",
}

export type EnvironmentPorts = {
  settings: SignInSettings
  legacy: AuthSettings["legacy"]
  canStore: boolean
  adminProblem(policy: MemberPolicy): Promise<AdminProblem | null>
  log: Log
}

// Decides at the start what the environment of an earlier version is still good for. A complete one becomes the first
// version of the settings, unless nobody could administer the result. Once any version is stored, it never counts again.
// Returns what an operator has to correct before this server can be used.
export async function takeOverEnvironment({ settings, legacy, canStore, adminProblem, log }: EnvironmentPorts): Promise<string[]> {
  const { signIn, variables } = legacy
  const isStored = (await settings.current()).origin !== "default"
  if (!isStored) {
    if (legacy.problems.length > 0) return legacy.problems
    if (!signIn) return canStore ? [] : [KEY_REQUIRED]
    const problem = await adminProblem(signIn)
    if (problem) return [ADMIN_PROBLEMS[problem]]
    const { clientSecret, ...values } = signIn
    if ((await settings.importOnce(() => ({ values, secrets: { clientSecret } }))) === "not_stored") {
      log("settings_not_stored", { area: settings.area, action: `${KEY_REQUIRED}. Until then the sign-in comes from the environment, and nobody can change it in the product` })
      return []
    }
  }
  if (variables.length > 0) log("environment_ignored", { area: settings.area, variables, note: "The stored settings apply. Remove these variables" })
  return []
}
