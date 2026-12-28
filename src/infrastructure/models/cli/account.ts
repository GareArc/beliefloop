import { spawn } from "node:child_process"
import { chmod, mkdir } from "node:fs/promises"
import type { CliInstallation } from "../../../modules/models"
import { DRIVERS } from "."
import type { Driver } from "./driver"

export const ACCOUNT_ACTIONS = ["login", "status", "logout"] as const satisfies (keyof Driver["account"])[]
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number]

// Hands the terminal to the vendor's own command, with the environment that calls get later. The person signs in there, and
// nothing of it passes through this process. Resolves to the exit code.
export async function runAccountCommand({ driver, executable, home }: CliInstallation, action: AccountAction, further: string[] = []): Promise<number> {
  const { account, environment } = DRIVERS[driver]
  await mkdir(home, { recursive: true, mode: 0o700 })
  await chmod(home, 0o700)
  const env = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TERM: process.env.TERM ?? "dumb", ...environment(home) }
  const child = spawn(executable, [...account[action], ...further], { cwd: home, env, shell: false, stdio: "inherit" })
  return new Promise(resolve => {
    child.once("exit", code => resolve(code ?? 1))
    child.once("error", () => resolve(127))
  })
}
