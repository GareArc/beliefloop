// The command that starts a setup, as a process of its own beside the running server.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { compose } from "../../src/composition"
import { loadAuthSettings } from "../../src/shared/config"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { CLIENT, DEPLOYMENT, KEY, LEGACY, ORIGIN, setUp, startGoogle } from "./sign-in-support"

setDefaultTimeout(30_000)

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
beforeEach(async () => {
  database = await createEmptyDatabase()
})
afterEach(() => database.drop())

const NO_GOOGLE = Object.fromEntries(Object.keys(LEGACY).map(name => [name, undefined]))
const start = (command: string[] = [], environment: Record<string, string | undefined> = {}) =>
  spawnApp({ DATABASE_URL: database.url, ...NO_GOOGLE, ...DEPLOYMENT, SETTINGS_ENCRYPTION_KEY: KEY, ...environment }, ["src/main.ts", ...command])
const codeIn = (output: string) => output.match(/^Setup code: (\S+)$/m)?.[1]

test("a new installation waits healthily, takes a code of the command once, and works on its own from the first Admin on", async () => {
  const server = start()
  const url = await server.waitUntilListening()
  const probe = await fetch(`${url}/readyz`)
  expect([probe.status, await probe.json()]).toMatchObject([200, { ready: true, auth: { ready: true, state: "setup_required", problems: [] } }])
  expect((await fetch(`${url}/api/session`)).status).toBe(401)
  await server.waitFor("setup_required")

  const earlier = codeIn((await start(["setup"]).exit()).output)!
  const { code: exitCode, output } = await start(["setup"]).exit()
  const code = codeIn(output)!
  expect([exitCode, output]).toEqual([0, expect.stringContaining(`Enter it at ${ORIGIN}/setup`)])
  // A model is set up in the product, so nobody has to give a key of one here.
  expect(output).not.toContain("DEEPSEEK_API_KEY")
  // Nothing of it stands in a log line, which a collector would keep.
  expect(output.split("\n").filter(line => line.startsWith("{") && line.includes(code))).toEqual([])
  const redeem = async (given: string) => (await fetch(`${url}/api/auth/setup/code`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: given }) })).status
  expect([await redeem(earlier), await redeem(code), await redeem(code)]).toEqual([403, 200, 403])
  expect((await start(["setup", "--recover"]).exit()).output).toContain("is not set up yet")

  // The rest needs the simulated Google, which the real entry point has no option for. So another process of the same
  // installation finishes the setup, and the server goes on without a restart.
  const google = startGoogle()
  const other = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: KEY, host: "127.0.0.1", port: 0 },
    { log: () => {}, identity: { kind: "google", auth: loadAuthSettings(DEPLOYMENT), issuer: { url: google.issuer, allowHttp: true } } },
  )
  try {
    const mira = await setUp(other)
    await server.waitFor("sign_in_configured")
    expect(await (await fetch(`${url}/readyz`)).json()).toMatchObject({ auth: { state: "configured" } })
    const headers = { Cookie: [...mira.cookies].map(([name, { value }]) => `${name}=${value}`).join("; ") }
    expect((await fetch(`${url}/api/session`, { headers })).status).toBe(200)
  } finally {
    await other.close()
    await google.stop()
  }

  const refused = await start(["setup"]).exit()
  expect([refused.code, refused.output]).toEqual([1, expect.stringContaining("is set up already")])
  expect(codeIn((await start(["setup", "--recover"]).exit()).output)).toBeDefined()
  const stopped = await server.exit("SIGTERM")
  expect(stopped.code).toBe(0)
  for (const secret of [code, earlier, KEY, CLIENT.clientSecret, DEPLOYMENT.SESSION_SECRET]) expect(stopped.output).not.toContain(secret)
})

test("without what it needs the command says what is missing and shows no value", async () => {
  const noKey = await start(["setup"], { SETTINGS_ENCRYPTION_KEY: undefined }).exit()
  expect([noKey.code, codeIn(noKey.output)]).toEqual([1, undefined])
  expect(noKey.output).toContain("SETTINGS_ENCRYPTION_KEY is required")
  const wrong = await start(["setup"], { PUBLIC_BASE_URL: "http://wrong.example", SETTINGS_ENCRYPTION_KEY: "short-settings-key" }).exit()
  expect(wrong.code).toBe(1)
  expect(wrong.output).toContain("SETTINGS_ENCRYPTION_KEY must have at least 32 characters")
  expect(wrong.output).not.toContain("short-settings-key")
  const noAddress = await start(["setup"], { PUBLIC_BASE_URL: "http://wrong.example" }).exit()
  expect(noAddress.output).toContain("PUBLIC_BASE_URL must be an origin")
  expect(noAddress.output).not.toContain("wrong.example")
})

test("an earlier installation with all variables starts as before", async () => {
  const server = start([], LEGACY)
  const probe = await fetch(`${await server.waitUntilListening()}/readyz`)
  expect([probe.status, await probe.json()]).toMatchObject([200, { auth: { state: "configured" } }])
  const { output } = await server.exit("SIGTERM")
  expect(output).toContain(`"event":"environment_ignored"`)
  for (const value of [CLIENT.clientSecret, "mira@example.com", KEY]) expect(output).not.toContain(value)
})
