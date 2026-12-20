import { expect, test } from "bun:test"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api"
import { readMigrations } from "../migrations"

const ROOT = new URL("../..", import.meta.url).pathname
const FIRST_PARENT = "00000000-0000-0000-0000-000000000000"

// `drizzle-kit generate` cannot be the check: it exits with 0 when it stops at an ambiguous rename.
test("the latest migration snapshot matches the schema files", async () => {
  const files = [...new Bun.Glob("src/infrastructure/postgres/schema/*.ts").scanSync(ROOT)]
  expect(files).not.toEqual([])
  const modules = await Promise.all(files.map(file => import(ROOT + file)))
  const { latest } = await readMigrations()
  const { id, prevId } = latest
  expect<unknown>({ ...generateDrizzleJson(Object.assign({}, ...modules)), id, prevId }).toEqual(latest)
})

test("the migrations form one chain without gaps", async () => {
  const { entries, snapshots, files } = await readMigrations()
  expect(files).toEqual(entries.map(entry => `${entry.tag}.sql`))
  expect(snapshots.map(snapshot => snapshot.prevId)).toEqual([FIRST_PARENT, ...snapshots.slice(0, -1).map(({ id }) => id)])
})

// The snapshots are not what runs. A migration may add hand-written statements, such as an extension or a first row.
test("every migration file holds the statements between its two snapshots", async () => {
  const { snapshots, statements } = await readMigrations()
  for (const [index, next] of snapshots.entries()) {
    const previous = snapshots[index - 1]
    if (!previous) continue
    const expected = await generateMigration(previous, next)
    expect(expected).not.toEqual([])
    expect(statements[index]).toEqual(expect.arrayContaining(expected.map(statement => statement.trim())))
  }
})

// Drizzle applies only migrations that are newer than the last one applied, and skips an older one silently.
test("every migration is newer than the one before it", async () => {
  const times = (await readMigrations()).entries.map(entry => entry.when)
  expect(times).toEqual([...new Set(times)].sort((a, b) => a - b))
})
