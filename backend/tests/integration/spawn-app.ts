import { memoryUrlOf, SIGN_IN_ENVIRONMENT } from "./support"

const PROJECT_ROOT = new URL("../..", import.meta.url).pathname
const START_TIMEOUT_MS = 15_000

// Nobody calls this. The app runs as a process of its own, and `bun test --changed` knows by imports alone what a test
// depends on.
export const spawned = () => import("../../src/main")

// Unless `environment` names MEMORY_DATABASE_URL, the app gets the Memory database that `memoryUrlOf` names for its
// DATABASE_URL. Set it to undefined to start the app without one.
export function spawnApp(environment: Record<string, string | undefined>, command = ["src/main.ts"]) {
  const memory = "MEMORY_DATABASE_URL" in environment ? {} : { MEMORY_DATABASE_URL: defaultMemoryUrl(environment.DATABASE_URL) }
  const env = Object.fromEntries(
    Object.entries({ PATH: process.env.PATH ?? "", PORT: "0", ...SIGN_IN_ENVIRONMENT, ...memory, ...environment }).filter(([, value]) => value !== undefined),
  ) as Record<string, string>
  const child = Bun.spawn([process.execPath, ...command], {
    cwd: PROJECT_ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  let output = ""
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) output += decoder.decode(chunk, { stream: true })
  }
  const drained = Promise.all([collect(child.stdout), collect(child.stderr)])

  const findEvent = (event: string) =>
    output
      .split("\n")
      .filter(line => line.startsWith("{") && line.endsWith("}"))
      .map(line => JSON.parse(line) as { event: string; port?: number })
      .find(entry => entry.event === event)

  async function waitFor(event: string) {
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline && child.exitCode === null) {
      const found = findEvent(event)
      if (found) return found
      await Bun.sleep(25)
    }
    throw new Error(`The app never logged ${event}:\n${output}`)
  }

  return {
    waitFor,
    waitUntilListening: async () => `http://127.0.0.1:${(await waitFor("listening")).port}`,
    async exit(signal?: NodeJS.Signals): Promise<{ code: number; output: string }> {
      if (signal) child.kill(signal)
      const code = await child.exited
      await drained
      return { code, output }
    },
  }
}

function defaultMemoryUrl(coreUrl: string | undefined) {
  if (coreUrl === undefined || !URL.canParse(coreUrl)) return undefined
  return memoryUrlOf(coreUrl)
}
