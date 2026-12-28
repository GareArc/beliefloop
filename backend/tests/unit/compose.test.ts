import { expect, test } from "bun:test"

const ROOT = new URL("../../..", import.meta.url).pathname
type Compose = { name: string; services: { db: { volumes: string[]; ports: string[] } }; volumes?: Record<string, unknown> }
// Bun knows no tag of Compose, and `!override` changes no value here.
const read = async (file: string) => Bun.YAML.parse((await Bun.file(ROOT + file).text()).replaceAll("!override ", "")) as Compose
const [deployment, forTests] = await Promise.all([read("compose.yaml"), read("compose.test.yaml")])

test("a deployment keeps its database in the folder volumes/, which Git ignores", async () => {
  expect(deployment.services.db.volumes).toEqual(["./volumes/db/data:/var/lib/postgresql"])
  expect(deployment.volumes).toBeUndefined()
  expect((await Bun.file(`${ROOT}.gitignore`).text()).split("\n")).toContain("/volumes/")
})

// Compose replaces a mount only if both have the same path in the container.
test("a test never reaches the data of a deployment", () => {
  const [name, path] = forTests.services.db.volumes[0]!.split(":")
  expect(path).toBe(deployment.services.db.volumes[0]!.split(":")[1])
  expect(Object.keys(forTests.volumes!)).toEqual([name!])
  expect(forTests.name).not.toBe(deployment.name)
  expect(forTests.services.db.ports).not.toEqual(deployment.services.db.ports)
})
