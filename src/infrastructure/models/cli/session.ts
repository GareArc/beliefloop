import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OperationError, OperationErrorCode } from "../../../../contracts"
import { throwIfStopped } from "../calls"
import type { Child, ProcessRunner } from "./process"

export type Limits = {
  // One line of the output, all of it, and all that it writes as diagnostics.
  frameBytes: number
  outputBytes: number
  errorBytes: number
  // From the start to the end of one process, whatever the deadline of the run.
  runtimeMs: number
  // How long a process may take to leave by itself.
  exitMs: number
}
export const LIMITS: Limits = { frameBytes: 8 * 1024 * 1024, outputBytes: 64 * 1024 * 1024, errorBytes: 1024 * 1024, runtimeMs: 10 * 60_000, exitMs: 2_000 }
const COMMAND_MS = 15_000

const { Unavailable, Timeout } = OperationErrorCode
// Fixed text only. What a tool prints can hold a prompt, a path or an account, so none of it leaves this folder.
export const broken = (what: string) => new OperationError(Unavailable, `The command-line tool ${what}`)

export type Frame = Record<string, unknown>
// One running tool that talks in lines of JSON.
export type Session = {
  send(frame: object): void
  endInput(): void
  // Ends without an error when the output ends. Rejects if a limit or a stop ends the process, or if a line is no JSON object.
  frames: AsyncGenerator<Frame>
}

// What a driver may do for one call: start the installed executable, in an empty directory that is removed afterwards.
export type Workspace = {
  directory: string
  // Writes a file that only this user can read, and returns its path.
  file(name: string, text: string): Promise<string>
  // Runs a short command that asks no model. Only a driver reads what it prints. `notes` is what it prints beside its output.
  command(args: readonly string[]): Promise<{ code: number | null; output: string; notes: string }>
  // `extra` is added to the environment of this one process.
  open(args: readonly string[], extra?: Readonly<Record<string, string>>): Session
}

export function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const PREFIX = "beliefloop-cli-"
// Far longer than any process may run, so that nothing which is still in use is that old.
const ABANDONED_MS = 6 * 60 * 60_000
// Removes what a server left that was killed in the middle of a call. Nothing depends on it, so it never fails.
export async function removeAbandoned(now: number): Promise<void> {
  const names = await readdir(tmpdir()).catch(() => [])
  for (const path of names.filter(name => name.startsWith(PREFIX)).map(name => join(tmpdir(), name))) {
    const age = now - ((await stat(path).catch(() => null))?.mtimeMs ?? now)
    if (age > ABANDONED_MS) await rm(path, { recursive: true, force: true }).catch(() => {})
  }
}

type WorkspacePorts = { run: ProcessRunner; executable: string; env: Record<string, string>; signal: AbortSignal; limits?: Limits }

// Whatever happens in `work`, every process it started is gone and its directory removed when this settles.
export async function withWorkspace<T>({ run, executable, env, signal, limits = LIMITS }: WorkspacePorts, work: (workspace: Workspace) => Promise<T>): Promise<T> {
  throwIfStopped(signal)
  const directory = await mkdtemp(join(tmpdir(), PREFIX))
  const running: { stop(isDone: boolean): Promise<void> }[] = []

  function start(args: readonly string[], runtimeMs: number, extra: Readonly<Record<string, string>> = {}) {
    throwIfStopped(signal)
    const child = run({ executable, args, env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: directory, ...env, ...extra }, cwd: directory })
    const watched = watch(child, { ...limits, runtimeMs }, signal)
    running.push(watched)
    return { child, ...watched }
  }

  let isDone = false
  try {
    const result = await work({
      directory,
      async file(name, text) {
        const path = join(directory, name)
        await writeFile(path, text, { mode: 0o600, flag: "wx" })
        return path
      },
      async command(args) {
        const { child, output, notes } = start(args, Math.min(limits.runtimeMs, COMMAND_MS))
        child.endInput()
        const printed = await textOf(output())
        return { code: await child.ended, output: printed, notes: await notes }
      },
      open(args, extra) {
        const { child, output } = start(args, limits.runtimeMs, extra)
        return { send: frame => child.write(`${JSON.stringify(frame)}\n`), endInput: () => child.endInput(), frames: readFrames(output(), limits.frameBytes) }
      },
    })
    isDone = true
    return result
  } finally {
    await Promise.all(running.map(({ stop }) => stop(isDone)))
    await rm(directory, { recursive: true, force: true })
  }
}

async function textOf(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder()
  let text = ""
  for await (const chunk of chunks) text += decoder.decode(chunk, { stream: true })
  return text
}

// Bounds one process. The first limit or stop that it meets ends the group, and `output` rejects with that reason.
function watch(child: Child, { outputBytes, errorBytes, runtimeMs, exitMs }: Limits, signal: AbortSignal) {
  let reason: OperationError | null = null
  const end = (why: OperationError) => {
    reason ??= why
    child.kill("SIGKILL")
  }
  const onAbort = () => {
    try {
      throwIfStopped(signal)
    } catch (error) {
      end(error as OperationError)
    }
  }
  signal.addEventListener("abort", onAbort, { once: true })
  const timer = setTimeout(() => end(new OperationError(Timeout, `The command-line tool took longer than ${runtimeMs} ms`)), runtimeMs)

  async function* countedNotes() {
    let size = 0
    for await (const chunk of child.stderr) {
      size += chunk.byteLength
      if (size > errorBytes) return end(broken("printed more diagnostics than it may"))
      yield chunk
    }
  }
  const notes = textOf(countedNotes()).catch(() => "")

  return {
    notes,
    async *output(): AsyncGenerator<Uint8Array> {
      let size = 0
      try {
        for await (const chunk of child.stdout) {
          size += chunk.byteLength
          if (size > outputBytes) end(broken("printed more than it may"))
          if (reason) break
          yield chunk
        }
      } catch {
        reason ??= broken("broke off")
      }
      if (reason) throw reason
    },
    async stop(isDone: boolean) {
      signal.removeEventListener("abort", onAbort)
      // After an answer it may leave by itself, which lets it save its own login. After a failure it may not do anything more.
      if (isDone && !reason) {
        child.endInput()
        await Promise.race([child.ended, Bun.sleep(exitMs)])
        child.kill("SIGTERM")
        await Promise.race([child.ended, Bun.sleep(exitMs)])
      }
      child.kill("SIGKILL")
      await child.ended
      clearTimeout(timer)
      await Promise.race([notes, Bun.sleep(exitMs)])
    },
  }
}

async function* readFrames(chunks: AsyncIterable<Uint8Array>, frameBytes: number): AsyncGenerator<Frame> {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let rest: Uint8Array[] = []
  let size = 0
  const parse = (last: Uint8Array): Frame | null => {
    let value: unknown
    try {
      const line = decoder.decode(Buffer.concat([...rest, last])).trim()
      if (line === "") return null
      value = JSON.parse(line)
    } catch {
      throw broken("printed something that is not its protocol")
    } finally {
      rest = []
      size = 0
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw broken("printed something that is not its protocol")
    return value as Frame
  }
  for await (const chunk of chunks) {
    let from = 0
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      if (size + at - from > frameBytes) throw broken("printed a longer line than it may")
      const frame = parse(chunk.subarray(from, at))
      from = at + 1
      if (frame) yield frame
    }
    const left = chunk.subarray(from)
    size += left.byteLength
    if (size > frameBytes) throw broken("printed a longer line than it may")
    if (left.byteLength > 0) rest.push(left)
  }
  // A line without its end was cut off, so nobody can tell what it said.
  if (size > 0) throw broken("broke off in the middle of a line")
}
