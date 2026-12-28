import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export type FakeUsage = { input: number; cached: number; output: number; reasoning: number }
export type FakeTurn = {
  pieces?: string[]
  finish?: "complete" | "truncated" | "refused"
  // Null: the tool reports none.
  usage?: FakeUsage | null
  fault?: string
}
export type FakeTool = { driver: "claude-code" | "codex" | "antigravity"; login?: "subscription" | "api_key" | "none"; version?: string; turns: FakeTurn[] }
export type Started = { kind: "turn" | "command" | "offspring"; pid: number; child?: number; args: string[]; cwd: string; env: Record<string, string>; prompt: string; instructions: string; model: string; maxOutputTokens?: number; thread?: any; catalog?: any }

const FAKE = new URL("./fake-cli.ts", import.meta.url).pathname
// Installs the simulated tool like an operator installs a real one: an executable, and a directory that only we can open.
export function installTool(tool: FakeTool) {
  const root = mkdtempSync(join(tmpdir(), "fake-cli-"))
  const executable = join(root, "tool.ts")
  const home = join(root, "home")
  writeFileSync(executable, `#!${process.execPath}\nimport ${JSON.stringify(FAKE)}\n`, { mode: 0o755 })
  mkdirSync(home, { mode: 0o700 })
  writeFileSync(join(home, "fake.json"), JSON.stringify(tool))
  const log = (): Started[] => {
    try {
      return readFileSync(join(home, "log.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line))
    } catch {
      return []
    }
  }
  return {
    installation: { driver: tool.driver, executable, home },
    turns: () => log().filter(({ kind }) => kind === "turn"),
    log,
    remove: () => rmSync(root, { recursive: true, force: true }),
  }
}

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    // A process that nobody has waited for yet has ended as well.
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"))
  } catch {
    return false
  }
}

// The two forms of an answer that every tool is asked for.
export const outputTurn = (output: unknown, more: Partial<FakeTurn> = {}): FakeTurn => ({ pieces: [JSON.stringify({ type: "output", output })], ...more })
export const callsTurn = (calls: { name: string; input: unknown }[], more: Partial<FakeTurn> = {}): FakeTurn => ({ pieces: [JSON.stringify({ type: "tool_calls", text: "", calls })], ...more })
