import type { ModelUsage } from "../../../../contracts"
import type { CliDriver } from "../../../modules/models"
import type { Workspace } from "./session"

// One question to a tool. The driver sees neither the tools of the role nor the schema of the answer: both are text by then.
export type Turn = {
  model: string
  instructions: string
  prompt: string
  maxOutputTokens: number
  // Gets each piece of the visible answer as it comes, and nothing of the reasoning.
  onText(piece: string): void
  // Sends what makes the tool ask its model. Everything before it costs nothing. While paid calls are paused it rejects.
  dispatch(send: () => void): Promise<void>
}

export const Finish = { Complete: "complete", Truncated: "truncated", Refused: "refused" } as const
export type Finish = (typeof Finish)[keyof typeof Finish]
// What the tool brought back. `finish` is what the vendor said about the end of the answer.
export type TurnEnd = { text: string; finish: Finish }

// What is known of the physical requests while a turn goes on. The driver keeps it up to date, so that a turn that fails or is
// stopped still tells what it cost.
export type Ledger = {
  // How many requests to the model were seen. A driver ends the tool as soon as there is a second one.
  requests: number
  // The model that answered, or null if nothing said it.
  model: string | null
  // Null while the vendor has not reported all of it.
  usage: ModelUsage | null
}

// Knows one tool: how it is started, what its lines mean, and how to tell that it cannot do more than answer. It throws an
// OperationError with a fixed text and never what the tool printed.
export type Driver = {
  name: CliDriver
  // The only versions that it may start. Each was checked for its requests, tools and limits. See docs/cli-models.md
  versions: readonly string[]
  // What the tool gets besides PATH, LANG and TMPDIR.
  environment(home: string): Record<string, string>
  // Arguments of the vendor's own commands for its login. They print to whoever runs them.
  account: Record<"login" | "status" | "logout", readonly string[]>
  version(workspace: Workspace): Promise<string | null>
  // Why the login in `home` may not be used, or null. It asks no model.
  loginProblem(workspace: Workspace, home: string): Promise<string | null>
  run(turn: Turn, workspace: Workspace, ledger: Ledger): Promise<TurnEnd>
}
