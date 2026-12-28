import { z } from "zod"
import type { ValueOf } from "../../../contracts"

// Command-line tools of model vendors that run on this server with a login of their own. BeliefLoop never reads that login.
export const CliDriver = { ClaudeCode: "claude-code", Codex: "codex", Antigravity: "antigravity" } as const
export type CliDriver = ValueOf<typeof CliDriver>

// Why a tool may answer no call yet, or null. A profile that names a refused one cannot be selected, and no setting changes
// that. Lift an entry only after the owner decided on it and a live test passed. Evidence: docs/cli-models.md
export const REFUSED_DRIVERS: Readonly<Record<CliDriver, string | null>> = {
  [CliDriver.ClaudeCode]: null,
  [CliDriver.Codex]: "Codex cannot limit the length of an answer, always offers a tool of its own, and can ask twice in one call",
  [CliDriver.Antigravity]: "Antigravity can neither run without its own tools nor be held to one request per call, and its terms forbid this use",
}

const AbsolutePath = z.string().regex(/^\/[^\0]*[^/\0]$/, "must be an absolute path without a slash at the end")
// Where the operator put one tool, and the directory that holds its login. One installation stands for one account.
export const CliInstallation = z.strictObject({ driver: z.enum(CliDriver), executable: AbsolutePath, home: AbsolutePath })
export type CliInstallation = z.infer<typeof CliInstallation>
