import { spawn } from "node:child_process"

// One child of this server. `stdout` and `stderr` have to be read, or the child stops at a full pipe.
export type Child = {
  write(text: string): void
  endInput(): void
  stdout: AsyncIterable<Uint8Array>
  stderr: AsyncIterable<Uint8Array>
  // Resolves when the child itself has ended. Also if it never started, with null.
  ended: Promise<number | null>
  // Reaches the child and everything that it started. Does nothing once they are gone.
  kill(signal: "SIGTERM" | "SIGKILL"): void
}
export type ProcessSpec = { executable: string; args: readonly string[]; env: Readonly<Record<string, string>>; cwd: string }
export type ProcessRunner = (spec: ProcessSpec) => Child

// Starts the file itself and no shell. The child gets this environment and nothing of the server's, which holds secrets. It
// leads a process group of its own, so that nothing it started can outlive it.
export const startProcess: ProcessRunner = ({ executable, args, env, cwd }) => {
  const child = spawn(executable, args, { cwd, env, shell: false, detached: true, stdio: ["pipe", "pipe", "pipe"] })
  const ended = new Promise<number | null>(resolve => {
    child.once("exit", code => resolve(code))
    child.once("error", () => resolve(null))
  })
  // The child may leave before it read everything. Its output says why, and not the broken pipe.
  child.stdin.on("error", () => {})
  return {
    write: text => void child.stdin.write(text),
    endInput: () => void child.stdin.end(),
    stdout: child.stdout,
    stderr: child.stderr,
    ended,
    kill(signal) {
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, signal)
      } catch {
        // The group is gone.
      }
    },
  }
}
