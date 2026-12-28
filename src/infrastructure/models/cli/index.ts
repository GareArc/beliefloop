import { stat } from "node:fs/promises"
import { type ModelUsage, OperationError, OperationErrorCode } from "../../../../contracts"
import { type CliInstallation, type CliProfile, CliDriver } from "../../../modules/models"
import { ModelConfigurationError } from "../../../shared/model-configuration"
import type { PaidCallGate } from "../../../shared/paid-calls"
import { antigravity } from "./antigravity"
import { claudeCode } from "./claude-code"
import { codex } from "./codex"
import type { Driver, Ledger, Turn, TurnEnd } from "./driver"
import { type ProcessRunner, startProcess } from "./process"
import { type Limits, LIMITS, removeAbandoned, withWorkspace } from "./session"

export const DRIVERS: Readonly<Record<CliDriver, Driver>> = { [CliDriver.ClaudeCode]: claudeCode, [CliDriver.Codex]: codex, [CliDriver.Antigravity]: antigravity }

export type CliAnswer = {
  // What the failure was, if there is no answer. It is never worth a repetition: the request may have reached the vendor.
  end: TurnEnd | OperationError
  model: string | null
  usage: ModelUsage | null
  // Requests to the model that the tool made beside the one that was booked before it started.
  unbooked: number
}
export type CliModels = {
  // Why the tool cannot answer now, or null. It asks no model. A short time old at most, for whoever only looks.
  problemOf(profile: CliProfile): Promise<string | null>
  // Rejects with the same reason, found out anew. Nothing was spent then.
  admit(profile: CliProfile, signal: AbortSignal): Promise<void>
  ask(profile: CliProfile, turn: Omit<Turn, "model" | "dispatch">, gate: PaidCallGate, signal: AbortSignal): Promise<CliAnswer>
}

export type CliPorts = {
  // Whether one person alone uses this workspace. The login of a person may not work for others.
  isSingleUser(): Promise<boolean>
  run?: ProcessRunner
  limits?: Limits
  now?(): number
}

const LOOK_MS = 30_000
const OTHERS_CAN_LOOK = 0o077

// The command-line tools on this server as models. They hold no state between two calls: each one starts its own process in
// its own empty directory, and only the login of the tool stays.
export function createCliModels({ isSingleUser, run = startProcess, limits = LIMITS, now = Date.now }: CliPorts): CliModels {
  let swept: Promise<void> | null = null
  const looked = new Map<string, { at: number; problem: Promise<string | null> }>()
  const workspaceOf = ({ driver, executable, home }: CliInstallation, signal: AbortSignal) => ({ run, executable, env: DRIVERS[driver].environment(home), signal, limits })

  async function find(installation: CliInstallation, signal: AbortSignal): Promise<string | null> {
    const { driver: name, executable, home } = installation
    const driver = DRIVERS[name]
    if (!(await isSingleUser())) return "This workspace has more than one active member, and the login of one person may not work for others"
    const [tool, directory] = await Promise.all([executable, home].map(path => stat(path).catch(() => null)))
    if (!tool?.isFile()) return "The tool is not installed where models.yaml says"
    if (!directory?.isDirectory()) return "The directory for its login does not exist"
    if ((directory.mode & OTHERS_CAN_LOOK) !== 0) return "Other users of this machine can open the directory of its login. Only the server may"
    await (swept ??= removeAbandoned(now()))
    return withWorkspace(workspaceOf(installation, signal), async workspace => {
      const version = await driver.version(workspace)
      if (version === null) return "The tool does not start"
      if (!driver.versions.includes(version)) return `Only version ${driver.versions.join(" or ")} was checked, and another one is installed`
      return driver.loginProblem(workspace, home)
    }).catch(error => {
      if (signal.aborted || !(error instanceof OperationError)) throw error
      return "The tool does not say how it is signed in"
    })
  }

  return {
    problemOf({ provider, installation }) {
      const known = looked.get(provider)
      if (known && now() - known.at < LOOK_MS) return known.problem
      const problem = find(installation, new AbortController().signal).catch(() => "The tool could not be checked")
      looked.set(provider, { at: now(), problem })
      return problem
    },

    async admit({ name, provider, model, installation }, signal) {
      const problem = await find(installation, signal)
      if (problem) throw new ModelConfigurationError(problem, { profile: name, provider, model })
    },

    async ask({ model, installation }, turn, gate, signal) {
      const ledger: Ledger = { requests: 0, model: null, usage: null }
      const dispatch = (send: () => void) => gate.issue(async () => send())
      const end = await withWorkspace(workspaceOf(installation, signal), workspace => DRIVERS[installation.driver].run({ ...turn, model, dispatch }, workspace, ledger)).catch((error: unknown) => {
        if (error instanceof OperationError) return error
        return new OperationError(OperationErrorCode.Unavailable, "The model call failed unexpectedly")
      })
      return { end, model: ledger.model, usage: ledger.usage, unbooked: Math.max(0, ledger.requests - 1) }
    },
  }
}
