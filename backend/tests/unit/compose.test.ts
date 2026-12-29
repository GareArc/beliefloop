import { expect, test } from "bun:test"

const ROOT = new URL("../../..", import.meta.url).pathname
type Compose = {
  name: string
  services: { db: { volumes: string[]; ports?: string[] }; app: { environment: Record<string, string> } }
  volumes?: Record<string, unknown>
}
const read = async (file: string) => Bun.YAML.parse(await Bun.file(ROOT + file).text()) as Compose
const [deployment, forTests] = await Promise.all([read("compose.yaml"), read("compose.test.yaml")])

const INTERNAL = {
  DATABASE_URL: "postgres://beliefloop:beliefloop@db:5432/beliefloop",
  MEMORY_DATABASE_URL: "postgres://beliefloop:beliefloop@db:5432/beliefloop_memory",
}
const pathOf = (volume: string) => volume.slice(volume.lastIndexOf(":") + 1)

test("a deployment keeps its database in the folder volumes/ unless .env names another one, and Git ignores it", async () => {
  expect(deployment.services.db.volumes).toEqual(["${DATA_DIR:-./volumes}/db/data:/var/lib/postgresql"])
  expect(deployment.volumes).toBeUndefined()
  expect((await Bun.file(`${ROOT}.gitignore`).text()).split("\n")).toContain("/volumes/")
})

test("the database of a deployment has no port, and .env can name another one by its whole URI", () => {
  expect(deployment.services.db.ports).toBeUndefined()
  const { DATABASE_URL, MEMORY_DATABASE_URL } = deployment.services.app.environment
  expect({ DATABASE_URL, MEMORY_DATABASE_URL }).toEqual({
    DATABASE_URL: `\${DATABASE_URL:-${INTERNAL.DATABASE_URL}}`,
    MEMORY_DATABASE_URL: `\${MEMORY_DATABASE_URL:-${INTERNAL.MEMORY_DATABASE_URL}}`,
  })
})

// Compose replaces a mount only if both have the same path in the container. A URI that the tests did not name would come
// from .env, which can be the one of a deployment.
test("a test never reaches the data of a deployment", () => {
  const [volume] = forTests.services.db.volumes
  expect(pathOf(volume!)).toBe(pathOf(deployment.services.db.volumes[0]!))
  expect(Object.keys(forTests.volumes!)).toEqual([volume!.split(":")[0]!])
  expect(forTests.name).not.toBe(deployment.name)
  expect(forTests.services.app.environment).toEqual(INTERNAL)
})
