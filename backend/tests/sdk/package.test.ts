import { afterAll, beforeAll, expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

// The folder `openapi/` on its own, as a package in the project of somebody else. Nothing of this repository is there.
const root = `${import.meta.dir}/../../..`
let project: string
beforeAll(async () => {
  project = await mkdtemp(`${tmpdir()}/consumer-`)
  const api = `${project}/node_modules/@beliefloop/api`
  await cp(`${root}/openapi`, api, { recursive: true, filter: path => !path.endsWith("/node_modules") })
  await cp(`${import.meta.dir}/consumer/index.ts`, `${project}/index.ts`)
  await Bun.write(`${project}/package.json`, JSON.stringify({ name: "consumer", type: "module" }))
})
afterAll(() => rm(project, { recursive: true }))

const run = (command: string[]) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd: project, stdout: "pipe", stderr: "pipe" })
  return { exitCode, output: `${stdout}${stderr}` }
}

test("it depends on nothing, and nothing in it names this machine", async () => {
  const files = (await Array.fromAsync(new Bun.Glob("**/*.ts").scan(`${project}/node_modules/@beliefloop/api`))).filter(name => name !== "openapi-ts.config.ts")
  expect(files).toContain("index.ts")
  for (const file of files) {
    const text = await Bun.file(`${project}/node_modules/@beliefloop/api/${file}`).text()
    const imported = [...text.matchAll(/\bfrom ["']([^"']+)["']/g)].map(([, from]) => from!)
    expect(imported.filter(from => !from.startsWith(".")), file).toEqual([])
    expect(text, file).not.toContain(resolve(root))
  }
  // The contract leaves nothing open, so neither may its types. What a comment says does not count.
  const types = (await Bun.file(`${root}/openapi/sdk/types.gen.ts`).text()).replace(/\/\*[\s\S]*?\*\/|'[^'\n]*'/g, "")
  expect(types.match(/\b(?:any|unknown)\b/g)).toBeNull()
  expect(await Bun.file(`${root}/openapi/package.json`).json()).not.toHaveProperty("dependencies")
})

test.each([["bundler", "ESNext"], ["nodenext", "NodeNext"]])("its types compile there and refuse a wrong call (%s)", (moduleResolution, module) => {
  const options = ["--strict", "--noUncheckedIndexedAccess", "--noEmit", "--target", "esnext", "--lib", "esnext,dom,dom.iterable", "--types", "", "--moduleResolution", moduleResolution, "--module", module]
  expect(run([process.execPath, `${root}/backend/node_modules/.bin/tsc`, ...options, "index.ts"])).toEqual({ exitCode: 0, output: "" })
})

test("its functions run there, with the address, the headers and the `fetch` of the caller", () => {
  const { exitCode, output } = run(["bun", "index.ts"])
  expect(exitCode, output).toBe(0)
  expect(JSON.parse(output)).toEqual({
    seen: [
      "GET https://beliefs.example.com/base/api/tickets/a%2Fb 1 beliefloop_session=session-1 ",
      "GET https://beliefs.example.com/base/api/findings?status=open&limit=20&unread=true 1 beliefloop_session=session-1 ",
      'POST https://beliefs.example.com/base/api/tickets/1/comments 1 beliefloop_session=session-1 {"text":"Hello"}',
      'PATCH https://beliefs.example.com/base/api/workspace 1 beliefloop_session=session-1 {"expectedVersion":1,"name":"New"}',
      "POST https://beliefs.example.com/base/api/auth/logout 1 beliefloop_session=session-1 {}",
      "GET https://beliefs.example.com/base/api/tickets/1 1 beliefloop_session=session-1 ",
      'POST https://beliefs.example.com/base/api/me/assistant/conversations/1/messages 1 beliefloop_session=session-1 {"text":"Is there a limit?"}',
    ],
    code: "conflict",
    status: 409,
    asked: "conflict",
  })
})
