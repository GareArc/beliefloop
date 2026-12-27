import { describe, expect, test } from "bun:test"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api"
import { CORE_MIGRATIONS, MEMORY_MIGRATIONS, readMigrations } from "../migrations"

const ROOT = new URL("../..", import.meta.url).pathname
const FIRST_PARENT = "00000000-0000-0000-0000-000000000000"

// Each database has its own schema files, its own migration history and its own statements that drizzle-kit cannot generate:
// the extensions that its queries need, and in Core the first rows and the trigger that keeps every Belief as it was written.
const DATABASES: [name: string, schemaFiles: string, folder: string, byHand: RegExp[]][] = [
  [
    "Core",
    "src/infrastructure/postgres/schema/*.ts",
    CORE_MIGRATIONS,
    [
      /^CREATE EXTENSION IF NOT EXISTS pg_trgm;$/,
      /^INSERT INTO "belief_space" \("id", "watermark"\) VALUES \(1, 0\);$/,
      /^INSERT INTO "dispatch_cursor" \("id", "watermark"\) VALUES \(1, 0\);$/,
      /^INSERT INTO "paid_call_control" \("id", "is_paused"\) VALUES \('all', false\);$/,
      /^(--.*\n)*CREATE FUNCTION "keep_belief"\(\) RETURNS trigger /,
      /^CREATE TRIGGER "beliefs_keep" BEFORE UPDATE OR DELETE ON "beliefs" FOR EACH ROW EXECUTE FUNCTION "keep_belief"\(\);$/,
    ],
  ],
  [
    "Memory",
    "src/infrastructure/postgres/memory-schema/*.ts",
    MEMORY_MIGRATIONS,
    [/^CREATE EXTENSION IF NOT EXISTS vector;$/, /^CREATE EXTENSION IF NOT EXISTS pg_trgm;$/],
  ],
]

describe.each(DATABASES)("%s migrations", (_, schemaFiles, folder, byHand) => {
  // `drizzle-kit generate` cannot be the check: it exits with 0 when it stops at an ambiguous rename.
  test("the latest migration snapshot matches the schema files", async () => {
    const files = [...new Bun.Glob(schemaFiles).scanSync(ROOT)]
    expect(files).not.toEqual([])
    const modules = await Promise.all(files.map(file => import(ROOT + file)))
    const { latest } = await readMigrations(folder)
    const { id, prevId } = latest
    expect<unknown>({ ...generateDrizzleJson(Object.assign({}, ...modules)), id, prevId }).toEqual(latest)
  })

  test("the migrations form one chain without gaps", async () => {
    const { entries, snapshots, files } = await readMigrations(folder)
    expect(files).toEqual(entries.map(entry => `${entry.tag}.sql`))
    expect(snapshots.map(snapshot => snapshot.prevId)).toEqual([FIRST_PARENT, ...snapshots.slice(0, -1).map(({ id }) => id)])
  })

  // The snapshots are not what runs. So every file holds exactly what drizzle-kit generates between its two snapshots, and
  // beside that only the statements that are listed above.
  test("the files hold the generated statements in their order, and nothing else but what was written by hand", async () => {
    const { snapshots, statements } = await readMigrations(folder)
    const others: string[] = []
    for (const [index, next] of snapshots.entries()) {
      const generated = (await generateMigration(snapshots[index - 1] ?? generateDrizzleJson({}), next)).map(statement => statement.trim())
      expect(generated).not.toEqual([])
      const isGenerated = (statement: string) => generated.includes(statement)
      expect(statements[index]!.filter(isGenerated)).toEqual(generated)
      others.push(...statements[index]!.filter(statement => !isGenerated(statement)))
    }
    expect(others).toEqual(byHand.map(statement => expect.stringMatching(statement)))
  })

  // Drizzle applies only migrations that are newer than the last one applied, and skips an older one silently.
  test("every migration is newer than the one before it", async () => {
    const times = (await readMigrations(folder)).entries.map(entry => entry.when)
    expect(times).toEqual([...new Set(times)].sort((a, b) => a - b))
  })
})

// Projection storage belongs to the Memory database. Removing a projection never needs a Core migration.
test("the Core and Memory histories share no table, and Core holds nothing of a projection", async () => {
  const [core, memory] = await Promise.all([readMigrations(CORE_MIGRATIONS), readMigrations(MEMORY_MIGRATIONS)])
  expect(memory.tables).toEqual(["projection_documents", "projection_indexes"])
  expect(core.tables.filter(table => memory.tables.includes(table))).toEqual([])
  for (const snapshot of core.snapshots) expect(Object.keys(snapshot.tables).some(name => /projection/.test(name))).toBe(false)
  expect(core.statements.flat().some(statement => /projection/i.test(statement))).toBe(false)
})

// `belief_space` holds the watermark of the log.
test("one table holds the Beliefs, without revisions, heads or reviews of their own", async () => {
  const [core, memory] = await Promise.all([readMigrations(CORE_MIGRATIONS), readMigrations(MEMORY_MIGRATIONS)])
  expect(core.tables.filter(table => /belief|review|revision/.test(table))).toEqual(["belief_space", "beliefs"])
  const columns = [...core.snapshots, ...memory.snapshots].flatMap(({ tables }) => Object.values(tables).flatMap(table => Object.keys((table as unknown as { columns: object }).columns)))
  expect(columns).toContain("belief_id")
  expect(columns.filter(name => /revision|review_id/.test(name) && name !== "head_revision")).toEqual([])
})

test("each database installs the extensions that its queries need, before anything else", async () => {
  const [core, memory] = await Promise.all([readMigrations(CORE_MIGRATIONS), readMigrations(MEMORY_MIGRATIONS)])
  const installed = (statements: string[]) => statements.filter(statement => /create extension/i.test(statement))
  // The search for similar Topics compares words in Core.
  expect(installed(core.statements.flat())).toEqual(["CREATE EXTENSION IF NOT EXISTS pg_trgm;"])
  expect(core.statements[0]![0]).toBe("CREATE EXTENSION IF NOT EXISTS pg_trgm;")
  expect(memory.statements[0]!.slice(0, 2)).toEqual(["CREATE EXTENSION IF NOT EXISTS vector;", "CREATE EXTENSION IF NOT EXISTS pg_trgm;"])
})
